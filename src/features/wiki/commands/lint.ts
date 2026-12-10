/**
 * /lint 命令实现（从 ui/llm-chat-view.ts 拆出）。
 * 宿主能力通过 LlmChatView 显式传入，命令自己负责提示词、执行与结果渲染。
 */
import {
  Notice,
} from "obsidian";
import {
  changeOf,
  errorMessage,
  formatChangeStat,
  isTaskCancelled,
  snapshotOf,
} from "../ui/chat-utils";
import type { ChatSession } from "../llm/sessions";
import {
  WIKI_INDEX_FILE,
  joinVaultPath,
  titleFromPath,
} from "../logic/paths";
import {
  buildLintPrompt,
  parseLintPlan,
  type LintPlan,
  type LintPlanPage,
} from "../logic/lint-agent";
import { removeFrontmatterKeys } from "../logic/tags";
import {
  ConfirmModal,
} from "../ui/modals";

import type { LlmChatView, PendingWikiSnapshot } from "../ui/llm-chat-view";

export async function runLint(host: LlmChatView, session: ChatSession): Promise<void> {
    if (host.ingesting) {
      new Notice("正在处理 Wiki 任务，可点击停止按钮中断", 2500);
      return;
    }
    host.beginTask();
    const progress = host.store.append(session.id, {
      role: "assistant",
      content: "正在全局检查 Wiki…",
    });
    if (!progress) {
      host.endTask();
      return;
    }
    host.renderMessages();

    let snapshot: PendingWikiSnapshot | null = null;
    let cleanedPaths: string[] = [];
    try {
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
      snapshot = await host.beginWikiSnapshot("全局体检", snapshotOf(loaded));

      host.assertActive();
      const cleaned = await host.wiki.cleanAuthorLinks(loaded);
      cleanedPaths = cleaned.changed;
      const { issues, report, pages } = await host.wiki.lint(cleaned.pages);
      host.assertActive();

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

      // 多轮补齐：首轮给全量目录 + 重点页节选，模型把「要改但没给全文」的页面
      // 放进 needFull，下一轮补全文再改一次。用户只敲一次 /lint，插件自己跑完，
      // 不再出现「本轮不具备条件，留待下一轮」。
      const applied = new Map<string, LintPlanPage>();
      const deleted = new Set<string>();
      const summaries: string[] = [];
      const tried = new Set<string>();
      const MAX_ROUNDS = 4;
      let focus: string[] = [];
      let round = 0;
      let roundsUsed = 0;

      while (round < MAX_ROUNDS) {
        round += 1;
        const focusSet = new Set(focus);
        const roundPages = round === 1 ? pages : pages.filter((page) => focusSet.has(page.path));
        if (roundPages.length === 0) break;

        const prompt = buildLintPrompt({
          root: host.wiki.root(),
          issues,
          index,
          maxTags,
          round,
          maxChars: budgetChars,
          pages: roundPages.map((page) => ({
            path: page.path,
            title: page.title,
            tags: page.tags,
            body: page.body,
          })),
        });
        host.setPending(
          round === 1
            ? "正在进行全局体检"
            : `正在补发全文（第 ${round} 轮 · ${roundPages.length} 页）`,
        );

        let plan: LintPlan;
        try {
          const text = await host.requestText(
            prompt,
            host.currentBackendId(),
            (status) => host.setPending(status),
            maxTokens,
          );
          host.assertActive();
          plan = parseLintPlan(text, host.wiki.root(), maxTags, existingPaths);
        } catch (error) {
          if (round === 1 || isTaskCancelled(error)) throw error;
          // 补齐轮失败不能吞掉前面几轮的结果：记一笔，按已有改动应用
          summaries.push(`补发全文未完成：${errorMessage(error)}`);
          break;
        }
        roundsUsed = round;
        if (plan.summary) summaries.push(plan.summary);
        for (const page of plan.pages) {
          // 补齐轮只接受本轮给了全文的页面，避免它凭目录改写没看过的页
          if (round > 1 && !focusSet.has(page.path)) continue;
          applied.set(page.path, page);
        }
        for (const path of plan.delete) deleted.add(path);

        const next = plan.needFull.filter(
          (path) => !applied.has(path) && !deleted.has(path) && !tried.has(path),
        );
        if (next.length === 0) break;
        focus = next;
        for (const path of next) tried.add(path);
      }

      // 同一页既更新又删除时以更新为准：删除是不可逆的，宁可少删
      const deletePaths = [...deleted].filter((path) => !applied.has(path));
      const summary = summaries.join("\n\n");

      if (deletePaths.length > 0 && !(await confirmLintDelete(host, deletePaths))) {
        progress.content = `${summary || "全局体检完成。"}\n\n已取消应用，未修改任何文件。`;
        return;
      }
      // 确认框期间也可能被停止：不要再写任何文件
      host.assertActive();

      const beforeByPath = new Map(pages.map((page) => [page.path, page.content]));
      // author 等属性里的 [[wiki 链接]] 会生成关系图谱孤立节点：
      // 这是确定性修复，不依赖 AI 是否返回了该页
      const linkPaths = new Set(
        issues.filter((issue) => issue.kind === "frontmatter-link").map((issue) => issue.path),
      );
      const authorKeys = ["author", "authors", "creator"];
      const appliedPages = [...applied.values()].map((page) =>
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

      const changes = appliedPages.map((page) =>
        changeOf(page.path, beforeByPath.get(page.path) ?? "", page.content),
      );
      if (appliedPages.length > 0) await host.wiki.writePages(appliedPages, false);
      if (deletePaths.length > 0) await host.wiki.deletePages(deletePaths);
      if (appliedPages.length > 0 || deletePaths.length > 0) await host.wiki.refreshIndex();
      await host.wiki.appendLog(
        "lint",
        `全局体检：更新 ${appliedPages.length} 页，删除 ${deletePaths.length} 页${
          roundsUsed > 1 ? `（${roundsUsed} 轮）` : ""
        }`,
      );

      const lines = [summary || "全局体检完成。", ""];
      lines.push(
        issues.length > 0 ? report : "本地检查未发现断链、空页、缺标题、属性链接等问题。",
        "",
      );
      if (roundsUsed > 1) {
        lines.push(`为了让模型看到全文，本次体检分 ${roundsUsed} 轮完成。`, "");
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
    } catch (error) {
      if (isTaskCancelled(error)) {
        // 取消不自动回退：已处理完的页面是完整的，保留更省事；要整体撤销有专门命令
        progress.content =
          cleanedPaths.length > 0
            ? `已停止全局体检：AI 的改动未应用；已清理 ${cleanedPaths.length} 个文件里 author 等属性的 wiki 链接（属于修复，保留不撤销）。`
            : "已停止全局体检，未应用任何改动。";
      } else {
        progress.content = `全局体检失败：${errorMessage(error)}`;
      }
    } finally {
      // 等快照记录落盘后再重绘，保证「查看改动」按钮立即出现
      await host.finishWikiSnapshot(snapshot, progress.content);
      host.clearPending();
      host.endTask();
      host.renderMessages();
      host.scrollToBottom();
      void host.saveSessions();
    }
  }

  /** 删除是破坏性操作，应用前统一确认一次 */
export function confirmLintDelete(host: LlmChatView, paths: string[]): Promise<boolean> {
    const preview = paths.slice(0, 12).map((path) => `• ${path}`).join("\n");
    const extra = paths.length > 12 ? `\n…等 ${paths.length} 个` : "";
    return new Promise((resolve) => {
      new ConfirmModal(
        host.app,
        "确认删除页面",
        `AI 计划删除以下 ${paths.length} 个页面：\n\n${preview}${extra}\n\n删除后无法从 Wiki 恢复。`,
        () => resolve(true),
        () => resolve(false),
      ).open();
    });
  }
