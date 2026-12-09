/**
 * /ingest 命令实现（从 ui/llm-chat-view.ts 拆出）。
 * 宿主能力通过 LlmChatView 显式传入，命令自己负责提示词、执行与结果渲染。
 */
import {
  Notice,
  TFile,
} from "obsidian";
import {
  parseBackendId,
} from "../llm/backend";
import {
  changeOf,
  errorMessage,
  formatChangeStat,
  isTaskCancelled,
  pageChangeLabel,
  snapshotOf,
  stripAgentNoise,
  type IngestChange,
} from "../ui/chat-utils";
import type { ChatSession } from "../llm/sessions";
import type { ChatMessage } from "../llm/types";
import {
  buildAgentIngestPrompt,
  buildIngestPrompt,
  type IngestTagOptions,
  diffPageSnapshots,
  mergeIngestPages,
  parseIngestResponse,
  splitIngestContent,
  validateIngestPages,
  type IngestPage,
} from "../logic/ingest";
import {
  isUnder,
  titleFromPath,
  wikiDir,
} from "../logic/paths";
import { AcpController } from "../ui/acp-controller";
import {
  VaultGit,
  resolveBasePath,
} from "../ui/vault-git";

import type { LlmChatView, PendingWikiSnapshot } from "../ui/llm-chat-view";

export async function runIngest(host: LlmChatView, session: ChatSession, arg: string): Promise<void> {
    if (host.ingesting) {
      new Notice("正在整理素材，可点击停止按钮中断", 2500);
      return;
    }
    host.beginTask();
    let snapshot: PendingWikiSnapshot | null = null;
    let message: ChatMessage | null = null;
    try {
      await host.wiki.ensure();
      snapshot = await host.beginWikiSnapshot(arg.trim() || "批量素材");
      if (!snapshot && !host.gitHintShown) {
        const base = resolveBasePath(host.app);
        if (base && !VaultGit.detect(base)) {
          host.gitHintShown = true;
          new Notice(
            "Vault 不是 Git 仓库，本次操作不会记录回滚快照。在库根执行 git init 后即可启用。",
            8000,
          );
        }
      }
      message = await ingestCore(host, session, arg, snapshot);
    } catch (error) {
      // ingestCore 内部已处理常规失败；这里兜底取消与意外异常
      if (isTaskCancelled(error)) {
        host.finishLocal(session, "已停止整理。已写入的页面保留在 Wiki，未处理的素材仍在 raw。", "ingest");
      } else {
        new Notice(`整理失败：${errorMessage(error)}`, 8000);
      }
    } finally {
      // 等历史记录落盘后再重绘，保证「查看改动」按钮立即出现
      await host.finishWikiSnapshot(snapshot, message?.content ?? "");
      host.endTask();
    }
    if (message) {
      host.renderMessages();
      void host.saveSessions();
    }
  }

  /** 指令执行前：提交 wiki 相关路径并记录 hash（Vault 不是 Git 仓库时返回 null） */

export async function ingestCore(host: LlmChatView, 
    session: ChatSession,
    arg: string,
    snapshot: PendingWikiSnapshot | null = null,
  ): Promise<ChatMessage | null> {
    if (!arg.trim()) {
      return ingestRawBatch(host, session, snapshot);
    }

    const rawBase = wikiDir(host.wiki.root(), "raw");
    const note = host.resolveNote(arg);
    if (!note) {
      host.finishLocal(
        session,
        "找不到要整理的笔记。用法：`/ingest` 批量处理 raw，或 `/ingest [[笔记]]` 指定 raw 下的单篇。",
        "ingest",
      );
      return null;
    }
    if (!isUnder(rawBase, note.path)) {
      host.finishLocal(
        session,
        `只能整理 \`${rawBase}/\` 下的素材。请先把「${note.basename}」放进该目录，或直接运行 \`/ingest\` 批量处理。`,
        "ingest",
      );
      return null;
    }

    const progress = host.store.append(session.id, {
      role: "assistant",
      content: `正在整理：${note.path}`,
      kind: "ingest",
    });
    if (!progress) return null;
    host.renderMessages();

    try {
      await host.wiki.ensure();
      const { pages, summary, changes } = await ingestNote(host, 
        note,
        tagOptions(host, ),
        (status) => host.setPending(status),
      );
      const target = await host.wiki.moveToLegacy(note);
      // 记下归档移动，回滚时能把素材搬回 raw（否则页面回滚了、素材留在 legacy）
      snapshot?.moved.push({ from: note.path, to: target });
      await host.wiki.refreshIndex();
      await host.wiki.appendLog("ingest", `${note.path} → ${pages.length} 个页面，归档 ${target}`);

      const heading = summary ? `${summary}\n\n` : "";
      const stats = new Map(changes.map((change) => [change.path, change]));
      progress.content = `${heading}已写入 ${pages.length} 个 Wiki 页面，源笔记已移到 \`${target}\`：\n\n${pages
        .map(
          (page) =>
            `- [[${page.path.replace(/\.md$/i, "")}|${page.title}]]（${pageChangeLabel(page)}）${formatChangeStat(stats.get(page.path))}`,
        )
        .join("\n")}`;
      host.rememberChanges(progress.content, changes);
    } catch (error) {
      if (isTaskCancelled(error)) {
        const byAgent = parseBackendId(host.currentBackendId())?.kind === "acp";
        progress.content = byAgent
          ? "已停止整理。ACP 代理是边写边改的，可能已写入部分页面（索引已重建）；源笔记仍在 raw，可再次运行 `/ingest` 补齐。"
          : "已停止整理，未写入任何页面，源笔记仍留在 raw。";
      } else {
        progress.content = `整理失败：${errorMessage(error)}\n\n如果 AI 输出不是合法 JSON，可重新运行 /ingest。源笔记仍留在 raw。`;
      }
    } finally {
      host.clearPending();
    }
    host.renderMessages();
    host.scrollToBottom();
    void host.saveSessions();
    return progress;
  }

  /** 解析一篇素材并写入 wiki（不重建索引、不移动文件）；长文自动分段避免输出被截断 */
export async function ingestNote(host: LlmChatView, 
    note: TFile,
    options: IngestTagOptions,
    onProgress?: (status: string) => void,
  ): Promise<{ pages: IngestPage[]; summary: string; changes: IngestChange[] }> {
    // ACP 后端走代理直写：由代理自己读素材、读已有页面并写入文件，不再传正文要 JSON
    const backend = parseBackendId(host.currentBackendId());
    if (backend?.kind === "acp") {
      return ingestNoteByAgent(host, backend.id, note, options, onProgress);
    }

    const content = await host.app.vault.cachedRead(note);
    const chunks = splitIngestContent(content);
    // 已有页面清单：让模型优先 update/append，而不是重复创建同名页面
    const existingPages = await host.wiki.listPages();
    const catalog = buildPageCatalog(host, existingPages);
    const collected: IngestPage[] = [];
    let summary = "";

    for (const [index, chunk] of chunks.entries()) {
      const part = chunks.length > 1 ? { index: index + 1, total: chunks.length } : undefined;
      onProgress?.(part ? `整理片段 ${part.index}/${part.total}` : "正在生成 Wiki 页面");
      const answer = await host.requestText(
        buildIngestPrompt(note.path, chunk, options, part, catalog),
        host.currentBackendId(),
        onProgress,
      );
      if (!answer.trim()) {
        throw new Error(
          `模型没有返回内容${part ? `（片段 ${part.index}/${part.total}）` : ""}`,
        );
      }
      const parsed = parseIngestResponse(answer);
      collected.push(...validateIngestPages(host.wiki.root(), parsed.pages, options.max));
      if (!summary && parsed.summary) summary = parsed.summary;
    }

    const pages = mergeIngestPages(collected);
    if (pages.length === 0) throw new Error("AI 未返回任何页面");
    onProgress?.("正在写入 Wiki 页面");
    const finalPages = applyPageActions(host, pages, existingPages);
    await host.wiki.writePages(finalPages, false);

    // 记录每个页面的改前 / 改后内容，供「查看改动」使用
    const beforeByPath = new Map(existingPages.map((page) => [page.path, page.content]));
    const changes: IngestChange[] = finalPages.map((page) =>
      changeOf(page.path, beforeByPath.get(page.path) ?? "", page.content),
    );

    // 标记实际是新建还是更新，供界面列出本次改动
    const existingPaths = new Set(existingPages.map((page) => page.path));
    const reported: IngestPage[] = pages.map((page) => {
      if (!existingPaths.has(page.path)) return { ...page, action: "create" };
      return { ...page, action: page.action === "update" ? "update" : "append" };
    });
    return { pages: reported, summary, changes };
  }

  /**
   * ACP 代理直写：给代理一个「读素材 → 读已有页面 → 写 `<wikiRoot>/wiki`」的任务，
   * 全程只自动放行该目录下的写入（禁止删除）；完成后用前后快照判断实际改动了哪些页面。
   */
export async function ingestNoteByAgent(host: LlmChatView, 
    runtimeId: string,
    note: TFile,
    options: IngestTagOptions,
    onProgress?: (status: string) => void,
  ): Promise<{ pages: IngestPage[]; summary: string; changes: IngestChange[] }> {
    const existingPages = await host.wiki.listPages();
    const before = snapshotOf(existingPages);
    const wikiBase = wikiDir(host.wiki.root(), "wiki");

    let controller = host.acpControllers.get(runtimeId);
    if (!controller) {
      controller = new AcpController({ app: host.app, plugin: host.plugin, runtimeId });
      host.acpControllers.set(runtimeId, controller);
    }
    host.acp = controller;
    controller.allowWritePrefix(wikiBase);

    let answer = "";
    try {
      onProgress?.("代理正在读取素材并写入 Wiki");
      answer = await host.collectAcpSummary(
        runtimeId,
        buildAgentIngestPrompt({
          root: host.wiki.root(),
          notePath: note.path,
          tags: {
            enabled: options.enabled,
            max: options.max,
            existing: options.existingTags,
          },
          catalog: buildPageCatalog(host, existingPages),
        }),
        onProgress,
      );
    } catch (error) {
      // 代理是边想边写的：被停止/失败时可能已经写了部分页面，
      // 必须重建索引，否则 index.md 与实际文件不一致
      await host.wiki.refreshIndex();
      throw error;
    } finally {
      controller.clearWritePrefixes();
    }

    await host.wiki.refreshIndex();
    const afterPages = await host.wiki.listPages();
    const after = snapshotOf(afterPages);
    const diff = diffPageSnapshots(before, after);
    const touched = [...diff.created, ...diff.updated];
    if (touched.length === 0) {
      throw new Error(
        "代理没有写入任何 Wiki 页面。请确认代理能读取素材文件，或改用直连后端；源笔记仍保留在 raw。",
      );
    }
    if (diff.deleted.length > 0) {
      await host.wiki.appendLog(
        "ingest",
        `代理删除了 ${diff.deleted.length} 个页面：${diff.deleted.join("、")}`,
      );
    }

    const byPath = new Map(afterPages.map((page) => [page.path, page]));
    const build = (path: string, action: "create" | "update"): IngestPage => {
      const page = byPath.get(path);
      return {
        path,
        action,
        title: page?.title ?? titleFromPath(path),
        content: after[path] ?? "",
        tags: page?.tags ?? [],
      };
    };
    const pages: IngestPage[] = [
      ...diff.created.map((path) => build(path, "create")),
      ...diff.updated.map((path) => build(path, "update")),
    ];

    const changes: IngestChange[] = [
      ...diff.created.map((path) => changeOf(path, "", after[path] ?? "")),
      ...diff.updated.map((path) => changeOf(path, before[path] ?? "", after[path] ?? "")),
    ];

    let summary = stripAgentNoise(answer).trim();
    if (summary.length > 2000) summary = `${summary.slice(0, 2000)}\n…（已截断）`;
    if (!summary) summary = `已写入 ${pages.length} 个 Wiki 页面。`;
    if (diff.deleted.length > 0) {
      summary += `\n\n注意：代理删除了 ${diff.deleted.length} 个页面：${diff.deleted.join("、")}`;
    }
    return { pages, summary, changes };
  }

  /** 把已有页面压成提示词清单（路径 | 标题 | 标签），最多 200 条 */
export function buildPageCatalog(host: LlmChatView, pages: { path: string; title: string; tags: string[] }[]): string[] {
    const base = `${wikiDir(host.wiki.root(), "wiki")}/`;
    const limit = 200;
    const lines = pages.slice(0, limit).map((page) => {
      const rel = page.path.startsWith(base) ? page.path.slice(base.length) : page.path;
      const tags = page.tags.length > 0 ? ` | ${page.tags.join(", ")}` : "";
      return `- ${rel} | ${page.title}${tags}`;
    });
    if (pages.length > limit) lines.push(`- …（其余 ${pages.length - limit} 个页面未列出）`);
    return lines;
  }

  /**
   * 按 action 把新内容与已有页面合并：
   * - update：直接覆盖（模型已返回完整正文）；
   * - append / 路径已存在但标了 create：把新正文追加到已有文件末尾，避免误删旧内容。
   */
export function applyPageActions(host: LlmChatView, 
    pages: IngestPage[],
    existing: { path: string; content: string }[],
  ): IngestPage[] {
    const byPath = new Map(existing.map((page) => [page.path, page]));
    return pages.map((page) => {
      const current = byPath.get(page.path);
      if (!current || page.action === "update") return page;
      const addition = page.content.replace(/^\s*#\s+.*(?:\r?\n)+/, "").trim();
      return {
        ...page,
        content: `${current.content.trimEnd()}\n\n${addition}`,
      };
    });
  }

  /** 读取设置里的标签配置 */
export function tagOptions(host: LlmChatView, existingTags: string[] = []): IngestTagOptions {
    const tags = host.plugin.settings.llm.tags;
    return { enabled: tags.enabled, max: tags.max, existingTags };
  }

  /** 批量整理 raw：成功写入 wiki 并移到 legacy，失败保留在 raw */
export async function ingestRawBatch(host: LlmChatView, 
    session: ChatSession,
    snapshot: PendingWikiSnapshot | null = null,
  ): Promise<ChatMessage | null> {
    await host.wiki.ensure();
    const notes = host.wiki.listRawNotes();
    if (notes.length === 0) {
      host.finishLocal(
        session,
        `\`${wikiDir(host.wiki.root(), "raw")}\` 里没有待整理的 .md 素材。`,
        "ingest",
      );
      return null;
    }

    const progress = host.store.append(session.id, {
      role: "assistant",
      content: "",
      kind: "ingest",
    });
    if (!progress) return null;
    host.renderMessages();

    let ok = 0;
    const failures: { path: string; message: string }[] = [];
    const archived: string[] = [];
    const changed: { note: string; pages: IngestPage[] }[] = [];
    const allChanges: IngestChange[] = [];
    // 批量时把前面页面生成的标签带给后续页面，鼓励复用而不是造新词
    const options = tagOptions(host, );
    const knownTags = new Set(await host.wiki.listTags());
    let cancelled = false;

    for (const [index, note] of notes.entries()) {
      progress.content = `正在整理 ${index + 1}/${notes.length}：${note.path}`;
      host.renderMessages();
      try {
        const { pages, changes } = await ingestNote(host, 
          note,
          {
            ...options,
            existingTags: [...knownTags],
          },
          (status) => host.setPending(`${index + 1}/${notes.length} ${status}`),
        );
        allChanges.push(...changes);
        for (const page of pages) {
          for (const tag of page.tags ?? []) knownTags.add(tag);
        }
        const target = await host.wiki.moveToLegacy(note);
        snapshot?.moved.push({ from: note.path, to: target });
        archived.push(target);
        changed.push({ note: note.path, pages });
        await host.wiki.appendLog(
          "ingest",
          `${note.path} → ${pages.length} 个页面，归档 ${target}`,
        );
        ok += 1;
      } catch (error) {
        // 用户停止：不再记成失败，剩余素材留在 raw
        if (isTaskCancelled(error)) {
          cancelled = true;
          break;
        }
        failures.push({ path: note.path, message: errorMessage(error) });
      }
    }
    host.clearPending();

    await host.wiki.refreshIndex();
    await host.wiki.appendLog(
      "ingest",
      `批量${cancelled ? "已停止" : "完成"}：成功 ${ok} 篇，失败 ${failures.length} 篇`,
    );

    const lines = [
      `批量整理${cancelled ? "已停止" : "完成"}：成功 ${ok} 篇，失败 ${failures.length} 篇。`,
    ];
    if (cancelled) {
      const rest = notes.length - ok - failures.length;
      lines.push(
        `剩余 ${Math.max(rest, 0)} 篇仍在 raw，可再次运行 \`/ingest\` 继续；要整体撤销已处理的部分，执行命令「回滚最近一次 Wiki 指令」。`,
      );
    }
    const stats = new Map(allChanges.map((change) => [change.path, change]));
    if (changed.length > 0) {
      lines.push("", "新增 / 修改的页面：");
      for (const item of changed) {
        lines.push(`- \`${item.note}\``);
        for (const page of item.pages) {
          lines.push(
            `  - [[${page.path.replace(/\.md$/i, "")}|${page.title}]]（${pageChangeLabel(page)}）${formatChangeStat(stats.get(page.path))}`,
          );
        }
      }
    }
    if (archived.length > 0) {
      lines.push("", "已归档到 legacy：", ...archived.map((path) => `- ${path}`));
    }
    if (failures.length > 0) {
      lines.push(
        "",
        "未处理成功（保留在 raw）：",
        ...failures.map(
          (item) => `- ${item.path}：${item.message.replace(/\n/g, "\n  ")}`,
        ),
      );
    }
    progress.content = lines.join("\n");
    host.rememberChanges(progress.content, allChanges);
    host.renderMessages();
    host.scrollToBottom();
    void host.saveSessions();
    return progress;
  }

  // ---------- /explore：吸收 → 验证 → 内化 → 迭代 ----------

  /** `/explore [主题]`：生成短篇写入 drafts，并在对话里挂上右键闭环入口 */
