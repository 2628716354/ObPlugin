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
import { buildLintPrompt, parseLintPlan } from "../logic/lint-agent";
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
      const prompt = buildLintPrompt({
        root: host.wiki.root(),
        issues,
        index,
        maxTags,
        pages: pages.map((page) => ({
          path: page.path,
          title: page.title,
          tags: page.tags,
          body: page.body,
        })),
      });

      host.setPending("正在进行全局体检");
      // 体检要输出完整页面内容，放宽输出上限，避免长结果被截断后反复重试
      const maxTokens = Math.max(8192, Math.min(host.plugin.settings.llm.maxTokens, 32768));
      const text = await host.requestText(
        prompt,
        host.currentBackendId(),
        (status) => host.setPending(status),
        maxTokens,
      );
      host.assertActive();
      const plan = parseLintPlan(
        text,
        host.wiki.root(),
        maxTags,
        pages.map((page) => page.path),
      );

      if (plan.delete.length > 0 && !(await confirmLintDelete(host, plan.delete))) {
        progress.content = `${plan.summary || "全局体检完成。"}\n\n已取消应用，未修改任何文件。`;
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
      const appliedPages = plan.pages.map((page) =>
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
      if (plan.delete.length > 0) await host.wiki.deletePages(plan.delete);
      if (appliedPages.length > 0 || plan.delete.length > 0) await host.wiki.refreshIndex();
      await host.wiki.appendLog(
        "lint",
        `全局体检：更新 ${appliedPages.length} 页，删除 ${plan.delete.length} 页`,
      );

      const lines = [plan.summary || "全局体检完成。", ""];
      lines.push(
        issues.length > 0 ? report : "本地检查未发现断链、空页、缺标题、属性链接等问题。",
        "",
      );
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
      if (plan.delete.length > 0) {
        lines.push("已删除的页面：");
        lines.push(...plan.delete.map((path) => `- \`${path}\``));
        lines.push("");
      }
      if (appliedPages.length === 0 && plan.delete.length === 0) {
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
