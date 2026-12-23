/**
 * /lint 命令实现（从 ui/llm-chat-view.ts 拆出）。
 * 宿主能力通过 LlmChatHost 显式传入，命令自己负责提示词、执行与结果渲染。
 *
 * 后端差异（阶段二改写）：
 * - 直连 API：补丁 JSON（edits: old → new，插件校验后应用；失败可拆批 / 单页整页重试）；
 * - ACP 代理：受限直写（只允许改计划列出的页面路径，拒绝终端与权限请求），
 *   落盘后由插件统一校验与兜底（空正文回滚、标签规范化、属性链接清理、路径改名）。
 */
import {
  changeOf,
  errorMessage,
  formatChangeStat,
  isTaskCancelled,
  snapshotOf,
  stripAgentNoise,
} from "../ui/chat-utils";
import type { ChatSession } from "../llm/sessions";
import { parseBackendId } from "../llm/backend";
import {
  WIKI_INDEX_FILE,
  joinVaultPath,
  titleFromPath,
  wikiDir,
} from "../logic/paths";
import type { LintIssue } from "../logic/lint";
import {
  buildLintAgentRewritePrompt,
  buildLintOutlinePrompt,
  buildLintRewritePrompt,
  parseLintOutline,
  parseLintPlan,
  planRewriteBatches,
  rewriteOutputBudgetChars,
  type LintPageDigest,
  type LintPlanPage,
} from "../logic/lint-agent";
import { guardLintDeletes, hasBodyContent } from "../logic/lint";
import { diffPageSnapshots } from "../logic/ingest";
import {
  AUTHOR_FRONTMATTER_KEYS,
  normalizeTags,
  parseFrontmatterTags,
  removeFrontmatterKeys,
  setTags,
  stripAuthorLinks,
} from "../logic/tags";
import { AcpController } from "../ui/acp-controller";
import type { WikiPage } from "../ui/wiki-service";
import { confirmAction } from "../../../core/ui/confirm-modal";
import { runWikiTask } from "./task";

import type { LlmChatHost } from "./host";

/** 改写调用总上限：防止大 Wiki 截断时反复自动拆分烧掉大量调用 */
const MAX_REWRITE_CALLS = 12;
/** 单次体检里自动拆分重试的总次数上限（跨批次共享） */
const MAX_SPLIT_TOTAL = 4;
/** 单个批次最多拆分几层 */
const MAX_SPLIT_DEPTH = 3;

export function runLint(host: LlmChatHost, session: ChatSession): Promise<void> {
  // 取消文案要带上已清理 / 改名的数量，所以放在任务闭包外
  let cleanedPaths: string[] = [];
  let renamedPaths: { from: string; to: string }[] = [];
  let linkFixedPaths: string[] = [];
  let agentRewrite = false;
  return runWikiTask(host, {
    session,
    busyNotice: "正在处理 Wiki 任务，可点击停止按钮中断",
    header: { content: "正在全局检查 Wiki…" },
    run: async (ctx) => {
      const progress = ctx.message;
      if (!progress) return;
      // 只读一次页面：
      // - 快照要用「清理前」的内容，便于回滚
      // - 本地检查要用「清理后」的内容，否则会重复报出已经修掉的属性链接
      const loaded = await host.wiki.listPages();
      if (loaded.length === 0) {
        const { report } = await host.wiki.lint(loaded);
        progress.content = report;
        return;
      }
      host.assertActive();
      await ctx.beginSnapshot("全局体检", snapshotOf(loaded));

      host.assertActive();
      const cleaned = await host.wiki.cleanAuthorLinks(loaded);
      cleanedPaths = cleaned.changed;
      // 文件名含 # 等字符会被 wikilink 当标题分隔符：先改名并同步改写链接，再体检
      const normalized = await host.wiki.fixUnsafePagePaths(cleaned.pages);
      renamedPaths = normalized.renames;
      linkFixedPaths = normalized.linkFixes;
      const { issues, report, pages } = await host.wiki.lint(normalized.pages);
      host.assertActive();

      const backend = parseBackendId(host.currentBackendId());
      const byAgent = backend?.kind === "acp";

      let index = "";
      try {
        index = await host.app.vault.adapter.read(
          joinVaultPath(host.wiki.root(), WIKI_INDEX_FILE),
        );
      } catch {
        index = "";
      }

      const maxTags = host.plugin.settings.llm.tags.max;
      // 体检要输出整页正文，放宽输出上限，避免长结果被截断后反复重试
      const maxTokens = Math.max(8192, Math.min(host.plugin.settings.llm.maxTokens, 32768));
      // 输入预算跟着「上下文预算」走：默认 1M 时取上限 16 万字，够放几十页正文
      const budgetChars = Math.max(
        40_000,
        Math.min(160_000, host.plugin.settings.llm.contextTokenBudget * 2),
      );
      const existingPaths = pages.map((page) => page.path);
      const originals: Record<string, string> = {};
      for (const page of pages) originals[page.path] = page.content;

      // 两阶段：① 只出计划（输出小、便宜，且不会改写没看全文的页）；
      // ② 按后端改写计划里要改的页面。用户只敲一次 /lint。
      const applied = new Map<string, LintPlanPage>();
      const deleted = new Set<string>();
      const summaries: string[] = [];
      let roundsUsed = 0;
      const digestOf = (page: WikiPage): LintPageDigest => ({
        path: page.path,
        title: page.title,
        tags: page.tags,
        body: page.body,
      });

      host.setPending("正在分析 Wiki 结构（只出调整计划）");
      const outlineText = await host.requestText(
        buildLintOutlinePrompt({
          root: host.wiki.root(),
          issues,
          index,
          maxTags,
          // 阶段一自己会把正文压到 2.4 万字上限（见 lint-agent 的 MAX_OUTLINE_CHARS）；
          // 这里传改写预算只是保证不超过用户设置的上下文预算
          maxChars: budgetChars,
          pages: pages.map(digestOf),
        }),
        host.currentBackendId(),
        (status) => host.setPending(status),
        // 计划只有路径与结论，不需要给到整页正文的输出上限
        Math.min(maxTokens, 8192),
      );
      host.assertActive();
      const outline = parseLintOutline(outlineText, host.wiki.root(), existingPaths);
      roundsUsed = 1;
      if (outline.summary) summaries.push(outline.summary);
      for (const path of outline.delete) deleted.add(path);

      const byPath = new Map(pages.map((page) => [page.path, page] as const));
      const beforeByPath = new Map(pages.map((page) => [page.path, page.content]));
      const targets = outline.rewrite
        .map((path) => byPath.get(path))
        .filter((page): page is WikiPage => Boolean(page));
      const targetDigests = targets.map(digestOf);

      const pushBlockedDeletes = (blocked: string[]): void => {
        if (blocked.length === 0) return;
        summaries.push(
          `以下 ${blocked.length} 个页面仍有其他页面链接指向，本次跳过删除（先修好断链或重试改写）：\n${blocked
            .map((path) => `- \`${path}\``)
            .join("\n")}`,
        );
      };

      let appliedPages: LintPlanPage[] = [];
      let deletePaths: string[] = [];
      let rewriteCalls = 0;
      let agentRewriteCalls = 0;

      if (byAgent && backend) {
        // ACP 代理是边读边改的：删除确认放在代理改写之前，
        // 用户取消时磁盘上不会留下代理的半成品改动
        const rewriteSet = new Set(targets.map((page) => page.path));
        deletePaths = [...deleted].filter((path) => !rewriteSet.has(path));
        if (deletePaths.length > 0) {
          if (!(await confirmLintDelete(host, deletePaths))) {
            progress.content = `${outline.summary || "全局体检完成。"}\n\n已取消应用：未执行 AI 改写与删除（确定性修复已保留）。`;
            return;
          }
          host.assertActive();
        }

        if (targetDigests.length > 0) {
          agentRewrite = true;
          host.setPending(`正在让 ACP 代理改写 ${targetDigests.length} 个页面`);
          const result = await rewriteLintByAgent(host, backend.id, {
            root: host.wiki.root(),
            targets: targetDigests,
            issues,
            maxTags,
            plan: outline.summary,
            beforePages: pages,
            onProgress: (status) => host.setPending(status),
          });
          host.assertActive();
          agentRewriteCalls = 1;
          roundsUsed += 1;
          appliedPages = result.pages;
          if (result.summary) summaries.push(result.summary);
          if (result.reverted.length > 0) {
            summaries.push(
              `以下 ${result.reverted.length} 个页面改写后没有正文，已恢复原内容：\n${result.reverted
                .map((path) => `- \`${path}\``)
                .join("\n")}`,
            );
          }
        }

        // 安全闸：改写后仍有页面指向的待删页不删，避免留下断链
        deletePaths = deletePaths.filter(
          (path) => !appliedPages.some((page) => page.path === path),
        );
        if (deletePaths.length > 0) {
          const appliedByPath = new Map(appliedPages.map((page) => [page.path, page.content]));
          const finalPages = pages.map((page) => ({
            path: page.path,
            content: appliedByPath.get(page.path) ?? page.content,
          }));
          const guarded = guardLintDeletes(deletePaths, finalPages);
          pushBlockedDeletes(guarded.blocked);
          deletePaths = guarded.keep;
        }
        if (deletePaths.length > 0) await host.wiki.deletePages(deletePaths);
        if (appliedPages.length > 0 || deletePaths.length > 0) await host.wiki.refreshIndex();
        await host.wiki.appendLog(
          "lint",
          `全局体检：更新 ${appliedPages.length} 页，删除 ${deletePaths.length} 页${
            roundsUsed > 1 ? `（${roundsUsed} 轮）` : ""
          }`,
        );
      } else {
        // 直连 API：按预算分批把计划里要改的页面全文发过去，按补丁协议改写
        const rewriteBudgetChars = Math.min(budgetChars, rewriteOutputBudgetChars(maxTokens));
        const allBatches = planRewriteBatches(targetDigests, rewriteBudgetChars);
        // 避免「要改的页太多」时无限调用：超出的批次明确告诉用户，而不是静默丢掉
        const MAX_BATCHES = 6;
        const batches = allBatches.slice(0, MAX_BATCHES);
        const skipped = allBatches.slice(MAX_BATCHES).flat();
        if (skipped.length > 0) {
          summaries.push(
            `还有 ${skipped.length} 页需要改写但超出本次批次上限（${MAX_BATCHES} 批），已先处理前 ${MAX_BATCHES} 批；可以再跑一次 /lint 继续。`,
          );
        }

        interface RewriteJob {
          pages: LintPageDigest[];
          label: string;
          depth: number;
          mode: "patch" | "full";
          retriedFull: boolean;
        }
        const pending: RewriteJob[] = batches.map((batchPages, batchIndex) => ({
          pages: batchPages,
          label: batches.length > 1 ? `第 ${batchIndex + 1}/${batches.length} 批` : "改写",
          depth: 0,
          mode: "patch",
          retriedFull: false,
        }));
        let splitCount = 0;
        while (pending.length > 0) {
          const job = pending.shift();
          if (!job) break;
          if (rewriteCalls >= MAX_REWRITE_CALLS) {
            const remaining =
              job.pages.length + pending.reduce((total, item) => total + item.pages.length, 0);
            summaries.push(
              `本次改写调用已达上限（${MAX_REWRITE_CALLS} 次），剩余 ${remaining} 页未处理；可以再跑一次 /lint 继续。`,
            );
            break;
          }
          const allowed = new Set(job.pages.map((page) => page.path));
          const simple = pending.length === 0 && job.pages.length === 1;
          host.setPending(
            simple
              ? `正在改写 ${job.pages.length} 个页面`
              : `正在改写（${job.label} · ${job.pages.length} 页）`,
          );
          try {
            rewriteCalls += 1;
            const text = await host.requestText(
              buildLintRewritePrompt({
                root: host.wiki.root(),
                issues,
                maxTags,
                pages: job.pages,
                batch: 1,
                batches: 1,
                maxChars: budgetChars,
                mode: job.mode,
              }),
              host.currentBackendId(),
              (status) => host.setPending(status),
              maxTokens,
            );
            host.assertActive();
            // 传全量页面原文：模型若顺带给出本批之外的页面也能解析，随后由 allowed 过滤掉
            const plan = parseLintPlan(
              text,
              host.wiki.root(),
              maxTags,
              existingPaths,
              originals,
            );
            roundsUsed += 1;
            if (plan.summary) summaries.push(plan.summary);
            // 只接受本批给了全文的页面，避免它凭目录改写没看过的页
            for (const page of plan.pages) {
              if (allowed.has(page.path)) applied.set(page.path, page);
            }
            for (const path of plan.delete) deleted.add(path);
          } catch (error) {
            if (isTaskCancelled(error)) throw error;
            const message = errorMessage(error);
            const invalidJson =
              error instanceof Error && error.message.includes("不是合法 JSON");
            const patchFailed = error instanceof Error && error.message.includes("补丁");
            const canSplit =
              job.pages.length > 1 &&
              job.depth < MAX_SPLIT_DEPTH &&
              splitCount < MAX_SPLIT_TOTAL;
            if ((invalidJson || patchFailed) && canSplit) {
              // 输出被截断 / 补丁对不上原文：折半拆小重试（受总拆分次数约束）
              splitCount += 1;
              const mid = Math.ceil(job.pages.length / 2);
              const left = job.pages.slice(0, mid);
              const right = job.pages.slice(mid);
              pending.unshift(
                {
                  pages: left,
                  label: `${job.label}（拆分 ${left.length} 页）`,
                  depth: job.depth + 1,
                  mode: job.mode,
                  retriedFull: false,
                },
                {
                  pages: right,
                  label: `${job.label}（拆分 ${right.length} 页）`,
                  depth: job.depth + 1,
                  mode: job.mode,
                  retriedFull: false,
                },
              );
              continue;
            }
            // 补丁模式失败（单页或拆不动了）：回退整页模式再试一次
            if ((invalidJson || patchFailed) && job.mode === "patch" && !job.retriedFull) {
              pending.unshift({
                ...job,
                mode: "full",
                retriedFull: true,
                label: `${job.label}（整页重试）`,
              });
              continue;
            }
            // 某批失败不能吞掉已完成的批次：记一笔，继续处理剩余批次
            summaries.push(`${job.label}未完成：${message}`);
          }
        }
        if (splitCount > 0) {
          summaries.push(
            `输出过长或补丁不匹配的改写批次已自动拆分重试 ${splitCount} 次（上限 ${MAX_SPLIT_TOTAL} 次）。`,
          );
        }

        // 同一页既更新又删除时以更新为准：删除是不可逆的，宁可少删
        deletePaths = [...deleted].filter((path) => !applied.has(path));
        // author 等属性里的 [[wiki 链接]] 会生成关系图谱孤立节点：
        // 这是确定性修复，不依赖 AI 是否返回了该页
        const linkPaths = new Set(
          issues.filter((issue) => issue.kind === "frontmatter-link").map((issue) => issue.path),
        );
        const authorKeys = [...AUTHOR_FRONTMATTER_KEYS];
        appliedPages = [...applied.values()].map((page) =>
          linkPaths.has(page.path)
            ? { ...page, content: removeFrontmatterKeys(page.content, authorKeys) }
            : page,
        );
        for (const path of linkPaths) {
          if (appliedPages.some((page) => page.path === path)) continue;
          const before = beforeByPath.get(path);
          if (!before) continue;
          const after = removeFrontmatterKeys(before, authorKeys);
          if (after === before) continue;
          const page = pages.find((item) => item.path === path);
          appliedPages.push({
            path,
            title: page?.title ?? titleFromPath(path),
            content: after,
            tags: page?.tags ?? [],
          });
        }

        // 安全闸：改写批次失败 / 截断时，仍有页面指向的待删页不删，避免留下断链
        if (deletePaths.length > 0) {
          const appliedByPath = new Map(appliedPages.map((page) => [page.path, page.content]));
          const finalPages = pages.map((page) => ({
            path: page.path,
            content: appliedByPath.get(page.path) ?? page.content,
          }));
          const guarded = guardLintDeletes(deletePaths, finalPages);
          pushBlockedDeletes(guarded.blocked);
          deletePaths = guarded.keep;
        }

        const summary = summaries.join("\n\n");
        if (deletePaths.length > 0 && !(await confirmLintDelete(host, deletePaths))) {
          progress.content = `${summary || "全局体检完成。"}\n\n已取消应用：未执行 AI 改写与删除（确定性修复已保留）。`;
          return;
        }
        // 确认框期间也可能被停止：不要再写任何文件
        host.assertActive();

        if (appliedPages.length > 0) await host.wiki.writePages(appliedPages, false);
        if (deletePaths.length > 0) await host.wiki.deletePages(deletePaths);
        if (appliedPages.length > 0 || deletePaths.length > 0) await host.wiki.refreshIndex();
        await host.wiki.appendLog(
          "lint",
          `全局体检：更新 ${appliedPages.length} 页，删除 ${deletePaths.length} 页${
            roundsUsed > 1 ? `（${roundsUsed} 轮）` : ""
          }`,
        );
      }

      const summary = summaries.join("\n\n");
      const changes = appliedPages.map((page) =>
        changeOf(page.path, beforeByPath.get(page.path) ?? "", page.content),
      );

      const lines = [summary || "全局体检完成。", ""];
      lines.push(
        issues.length > 0
          ? report
          : "本地检查未发现断链、空页、缺标题、重复标题、标签、属性链接、孤儿页或加粗失效问题。",
        "",
      );
      if (byAgent) {
        const totalCalls = 1 + agentRewriteCalls;
        if (totalCalls > 1) {
          lines.push(
            `本次体检共调用模型 ${totalCalls} 次（1 次出计划 + 1 次 ACP 代理改写）。`,
            "",
          );
        }
      } else if (rewriteCalls > 0) {
        const totalCalls = 1 + rewriteCalls;
        if (totalCalls > 1) {
          lines.push(
            `本次体检共调用模型 ${totalCalls} 次（1 次出计划 + ${rewriteCalls} 次改写）。`,
            "",
          );
        }
      }
      if (renamedPaths.length > 0) {
        lines.push(`已规范 ${renamedPaths.length} 个含 # 等链接特殊字符的文件名（并同步改写 [[链接]]）：`);
        lines.push(
          ...renamedPaths
            .slice(0, 8)
            .map((item) => `- \`${item.from}\` → \`${item.to}\``),
        );
        if (renamedPaths.length > 8) lines.push(`- …等 ${renamedPaths.length} 个`);
        lines.push("");
      }
      if (linkFixedPaths.length > 0) {
        lines.push(
          `已修正 ${linkFixedPaths.length} 个页面里历史遗留的 # 文件名链接（# → Sharp，目标页已存在）：`,
        );
        lines.push(...linkFixedPaths.slice(0, 8).map((path) => `- \`${path}\``));
        if (linkFixedPaths.length > 8) lines.push(`- …等 ${linkFixedPaths.length} 个`);
        lines.push("");
      }
      if (cleanedPaths.length > 0) {
        lines.push(
          `已清理 ${cleanedPaths.length} 个文件里 author 等属性的 wiki 链接（关系图谱不再出现孤立作者节点）：`,
        );
        lines.push(...cleanedPaths.slice(0, 8).map((path) => `- \`${path}\``));
        if (cleanedPaths.length > 8) lines.push(`- …等 ${cleanedPaths.length} 个`);
        lines.push("");
      }
      if (appliedPages.length > 0) {
        const stats = new Map(changes.map((change) => [change.path, change]));
        lines.push("调整的页面：");
        for (const page of appliedPages) {
          lines.push(
            `- [[${page.path.replace(/\.md$/i, "")}|${page.title}]]（更新）${formatChangeStat(stats.get(page.path))}`,
          );
        }
        lines.push("");
      }
      if (deletePaths.length > 0) {
        lines.push("已删除的页面：");
        lines.push(...deletePaths.map((path) => `- \`${path}\``));
        lines.push("");
      }
      if (appliedPages.length === 0 && deletePaths.length === 0) {
        lines.push("本次没有需要修改的页面。");
      }
      progress.content = lines.join("\n").trim();
      host.rememberChanges(progress.content, changes);
    },
    // 取消不自动回退：已处理完的页面是完整的，保留更省事；要整体撤销有专门命令
    cancelled: () => {
      const fixes: string[] = [];
      if (renamedPaths.length > 0) fixes.push(`规范 ${renamedPaths.length} 个含特殊字符的文件名`);
      if (linkFixedPaths.length > 0) fixes.push(`修正 ${linkFixedPaths.length} 个页面里的 # 文件名链接`);
      if (cleanedPaths.length > 0) {
        fixes.push(`清理 ${cleanedPaths.length} 个文件里 author 等属性的 wiki 链接`);
      }
      if (agentRewrite) {
        return fixes.length > 0
          ? `已停止全局体检：ACP 代理是边读边改的，可能已改写部分页面（可用「回滚最近一次 Wiki 指令」撤销）；已${fixes.join("、")}（属于修复，保留不撤销）。`
          : "已停止全局体检：ACP 代理是边读边改的，可能已改写部分页面（可用「回滚最近一次 Wiki 指令」撤销）。";
      }
      return fixes.length > 0
        ? `已停止全局体检：AI 的改动未应用；已${fixes.join("、")}（属于修复，保留不撤销）。`
        : "已停止全局体检，未应用任何改动。";
    },
    failed: (_ctx, error) => ({
      content: agentRewrite
        ? `全局体检失败：${errorMessage(error)}\n\nACP 代理是边读边改的，可能已写入部分页面（可用「回滚最近一次 Wiki 指令」撤销）。`
        : `全局体检失败：${errorMessage(error)}`,
    }),
  });
}

interface LintAgentRewriteResult {
  pages: LintPlanPage[];
  summary: string;
  reverted: string[];
}

/**
 * ACP 代理受限直写改写：
 * - 只允许写 `wiki/` 下计划列出的页面路径（控制器拒绝名单外写入 / 终端 / 权限请求）；
 * - 完成后按前后快照识别实际改动，并做落盘校验：
 *   空正文回滚到改写前、标签规范化并限量、清掉属性里的 wiki 链接（兜底）；
 * - 删除由调用方在代理改写前确认、改写后经安全闸执行（代理不能直接删文件）。
 */
async function rewriteLintByAgent(
  host: LlmChatHost,
  runtimeId: string,
  input: {
    root: string;
    targets: LintPageDigest[];
    issues: LintIssue[];
    maxTags: number;
    plan: string;
    beforePages: WikiPage[];
    onProgress: (status: string) => void;
  },
): Promise<LintAgentRewriteResult> {
  const wikiBase = wikiDir(input.root, "wiki");
  let controller = host.acpControllers.get(runtimeId);
  if (!controller) {
    controller = new AcpController({ app: host.app, plugin: host.plugin, runtimeId });
    host.acpControllers.set(runtimeId, controller);
  }
  host.acp = controller;
  controller.allowWritePrefix(wikiBase);
  controller.beginRestrictedWrite(input.targets.map((page) => page.path));

  let answer = "";
  try {
    answer = await host.collectAcpSummary(
      runtimeId,
      buildLintAgentRewritePrompt({
        root: input.root,
        targets: input.targets,
        issues: input.issues,
        maxTags: input.maxTags,
        plan: input.plan,
      }),
      input.onProgress,
    );
  } catch (error) {
    // 代理是边想边写的：被停止 / 失败时可能已经写了部分页面，先重建索引
    await host.wiki.refreshIndex();
    throw error;
  } finally {
    controller.clearWritePrefixes();
    controller.endRestrictedWrite();
  }

  // 落盘后统一校验：路径特殊字符兜底改名，再对比前后快照
  const fixed = await host.wiki.fixUnsafePagePaths(await host.wiki.listPages());
  const afterPages = fixed.pages;
  const afterByPath = new Map(afterPages.map((page) => [page.path, page] as const));
  const beforeSnap = snapshotOf(input.beforePages);
  const afterContent: Record<string, string> = snapshotOf(afterPages);
  const diff = diffPageSnapshots(beforeSnap, afterContent);

  // 控制器已限制只能写名单内页面，这里再兜底清掉意外新建的文件
  if (diff.created.length > 0) {
    await host.wiki.deletePages(diff.created);
    for (const path of diff.created) delete afterContent[path];
  }

  const reverted: string[] = [];
  for (const path of diff.updated) {
    const page = afterByPath.get(path);
    const before = beforeSnap[path];
    if (!page || before === undefined) continue;
    let content = afterContent[path] ?? page.content;
    let dirty = false;

    const parsed = parseFrontmatterTags(content);
    if (!hasBodyContent(parsed.body)) {
      // 空正文会直接把原页面清空：回滚到改写前内容
      await host.wiki.writePages(
        [{ path, title: titleFromPath(path), content: before }],
        false,
      );
      afterContent[path] = before;
      reverted.push(path);
      continue;
    }
    if (
      parsed.invalid.length > 0 ||
      parsed.duplicates.length > 0 ||
      parsed.tags.length > input.maxTags
    ) {
      content = setTags(content, normalizeTags(parsed.tags, input.maxTags));
      dirty = true;
    }
    // 只清掉 author 等属性里确实含 [[链接]] 的属性（纯文本作者名保留）
    const cleaned = stripAuthorLinks(content, AUTHOR_FRONTMATTER_KEYS);
    if (cleaned !== content) {
      content = cleaned;
      dirty = true;
    }
    if (dirty) {
      await host.wiki.writePages([{ path, title: page.title, content }], false);
      afterContent[path] = content;
    }
  }

  const changedPaths = diff.updated.filter((path) => afterContent[path] !== beforeSnap[path]);
  const pages: LintPlanPage[] = changedPaths.map((path) => {
    const page = afterByPath.get(path);
    return {
      path,
      title: page?.title ?? titleFromPath(path),
      content: afterContent[path] ?? "",
      tags: page?.tags ?? [],
    };
  });

  let summary = stripAgentNoise(answer).trim();
  if (summary.length > 1500) summary = `${summary.slice(0, 1500)}\n…（已截断）`;
  if (diff.created.length > 0) {
    summary += `\n\n注意：代理新建了 ${diff.created.length} 个未授权页面，已删除：${diff.created.join("、")}`;
  }
  if (diff.deleted.length > 0) {
    summary += `\n\n注意：代理删除了 ${diff.deleted.length} 个页面：${diff.deleted.join("、")}`;
  }
  return { pages, summary, reverted };
}

/** 删除是破坏性操作，应用前统一确认一次 */
export function confirmLintDelete(host: LlmChatHost, paths: string[]): Promise<boolean> {
  const preview = paths.slice(0, 12).map((path) => `• ${path}`).join("\n");
  const extra = paths.length > 12 ? `\n…等 ${paths.length} 个` : "";
  return new Promise((resolve) => {
    confirmAction(host.app, {
      title: "确认删除页面",
      message: `AI 计划删除以下 ${paths.length} 个页面：\n\n${preview}${extra}\n\n删除后无法从 Wiki 恢复。`,
      cta: "删除",
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}
