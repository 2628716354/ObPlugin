/**
 * 探索短篇的文档内入口：带 `obplugin-explore: true` 属性的 Markdown 短篇，
 * 在编辑器右键菜单与文档底部悬浮追问条里直接 ask / grill me。
 *
 * 问答走对话面板的 explore 消息与 `runExploreAsk` / `exploreGrill`，
 * 文档内触发的轮次答完自动写回短篇文末（`options.commit`），
 * 不依赖原来的 `/explore` 对话还在不在。
 */
import { MarkdownView, setIcon, TFile, type Menu, type TAbstractFile, type WorkspaceLeaf } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import { errorMessage } from "../../../core/errors";
import { claimMenuItem } from "../../../core/host/menu";
import { createIconButton } from "../../../core/ui/icon-button";
import { attachTooltip } from "../../../core/ui/tooltip";
import { exploreAsk, exploreExplain, exploreGrill, reformatExploreDoc, runExploreAsk } from "../commands/explore";
import { isExploreFrontmatter, MAX_EXPLORE_QUESTIONS, parseQuestions } from "../logic/explore";
import { openLlmChatView, type LlmChatView } from "./llm-chat-view";

import { Notice } from "../../../core/ui/notice";
interface ExploreBar {
  leaf: WorkspaceLeaf;
  view: MarkdownView;
  path: string;
  el: HTMLElement;
  input: HTMLTextAreaElement;
  destroy(): void;
}

function isExploreFile(host: FeatureHost, file: TFile | null): boolean {
  if (!file || file.extension.toLowerCase() !== "md") return false;
  const cache = host.app.metadataCache.getFileCache(file);
  return isExploreFrontmatter(cache?.frontmatter as Record<string, unknown> | undefined);
}

/** 打开对话面板并确认不处于任务中；失败给出提示 */
async function ensureChatReady(host: FeatureHost): Promise<LlmChatView | null> {
  const view = await openLlmChatView(host);
  if (!view) {
    new Notice("无法打开 LLM 对话面板", 4000);
    return null;
  }
  if (view.streaming || view.ingesting) {
    new Notice("请等待当前任务完成", 2500);
    return null;
  }
  return view;
}

async function openDocAsk(host: FeatureHost, path: string): Promise<void> {
  const view = await ensureChatReady(host);
  if (!view) return;
  const entry = view.ensureExploreEntry(path);
  if (!entry) return;
  await exploreAsk(view, entry.message, { commit: true });
}

async function openDocGrill(host: FeatureHost, path: string): Promise<void> {
  const view = await ensureChatReady(host);
  if (!view) return;
  const entry = view.ensureExploreEntry(path);
  if (!entry) return;
  await exploreGrill(view, entry.message, { commit: true });
}

async function openDocReformat(host: FeatureHost, path: string): Promise<void> {
  const view = await ensureChatReady(host);
  if (!view) return;
  await reformatExploreDoc(view, path);
}

async function openDocExplain(host: FeatureHost, path: string): Promise<void> {
  const view = await ensureChatReady(host);
  if (!view) return;
  const entry = view.ensureExploreEntry(path);
  if (!entry) return;
  await exploreExplain(view, entry.message, { commit: true });
}

/** 悬浮条直接提交问题（跳过问答弹窗）；成功调度后返回 true 让调用方清空输入 */
async function submitDocQuestion(
  host: FeatureHost,
  path: string,
  questions: string[],
): Promise<boolean> {
  const view = await ensureChatReady(host);
  if (!view) return false;
  const entry = view.ensureExploreEntry(path);
  if (!entry) return false;
  void runExploreAsk(view, entry.session, entry.message, questions, { commit: true }).catch(
    (error) => {
      new Notice(`提问失败：${errorMessage(error)}`, 8000);
    },
  );
  return true;
}

/** 给一篇探索短篇的菜单补上 ask / grill me 两项；同一份菜单只挂一次 */
function addExploreDocMenuItems(menu: Menu, host: FeatureHost, file: TFile): void {
  if (claimMenuItem(menu, "explore-doc-ask")) {
    menu.addItem((item) =>
      item
        .setTitle(`ask · 提出疑问（≤${MAX_EXPLORE_QUESTIONS}）`)
        .setIcon("help-circle")
        .onClick(() => void openDocAsk(host, file.path)),
    );
  }
  if (claimMenuItem(menu, "explore-doc-grill")) {
    menu.addItem((item) =>
      item
        .setTitle(`grill me · 拷打我（≤${MAX_EXPLORE_QUESTIONS}）`)
        .setIcon("swords")
        .onClick(() => void openDocGrill(host, file.path)),
    );
  }
  if (claimMenuItem(menu, "explore-doc-explain")) {
    menu.addItem((item) =>
      item
        .setTitle("explain · 直接讲解")
        .setIcon("lightbulb")
        .onClick(() => void openDocExplain(host, file.path)),
    );
  }
  if (claimMenuItem(menu, "explore-doc-reformat")) {
    menu.addItem((item) =>
      item
        .setTitle("调整格式 · 按最新短篇格式整理")
        .setIcon("file-text")
        .onClick(() => void openDocReformat(host, file.path)),
    );
  }
}

function createExploreBar(
  host: FeatureHost,
  leaf: WorkspaceLeaf,
  view: MarkdownView,
  path: string,
): ExploreBar {
  const contentEl = view.contentEl;
  contentEl.addClass("obplugin-explore-host");
  const root = contentEl.createDiv({ cls: "obplugin-explore-bar" });
  const icon = root.createSpan({ cls: "obplugin-explore-bar-icon" });
  setIcon(icon, "message-square");
  attachTooltip(icon, [
    "这是 /explore 生成的探索短篇",
    "提问 / 拷打的问答会自动写回文末「学与问」",
  ]);

  const input = root.createEl("textarea", { cls: "obplugin-explore-input" });
  input.rows = 1;
  input.placeholder = "针对这篇短篇提问，Enter 提交（≤3 题，一行一个；Shift+Enter 换行）";

  let submitting = false;
  const submit = async (): Promise<void> => {
    if (submitting) return;
    const questions = parseQuestions(input.value);
    if (questions.length === 0) {
      new Notice("请输入你的疑问");
      return;
    }
    submitting = true;
    try {
      const accepted = await submitDocQuestion(host, path, questions);
      if (accepted) {
        input.value = "";
        input.style.height = "";
      }
    } finally {
      submitting = false;
    }
  };
  const grill = async (): Promise<void> => {
    if (submitting) return;
    submitting = true;
    try {
      await openDocGrill(host, path);
    } finally {
      submitting = false;
    }
  };

  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 96)}px`;
  });

  createIconButton(root, {
    icon: "send",
    tooltip: "提问：就这篇短篇提出疑问（Enter）",
    baseClass: "obplugin-explore-send",
    label: "提问",
    onClick: () => void submit(),
  });
  createIconButton(root, {
    icon: "swords",
    tooltip: `grill me · 让 AI 出题拷打你（≤${MAX_EXPLORE_QUESTIONS} 题）；未提交的题会原样恢复`,
    baseClass: "obplugin-explore-grill",
    label: "拷打",
    onClick: () => void grill(),
  });

  return {
    leaf,
    view,
    path,
    el: root,
    input,
    destroy: () => {
      root.remove();
      contentEl.removeClass("obplugin-explore-host");
    },
  };
}

/** 挂载文档内入口；返回的清理函数可重复调用 */
export function setupExploreDocUi(host: FeatureHost): () => void {
  const bars = new Map<WorkspaceLeaf, ExploreBar>();

  const refreshAll = (): void => {
    if (host.scope.disposed) return;
    const leaves = host.app.workspace.getLeavesOfType("markdown");
    for (const [leaf, bar] of bars) {
      if (!leaves.includes(leaf)) {
        bar.destroy();
        bars.delete(leaf);
      }
    }
    for (const leaf of leaves) {
      const view = leaf.view;
      const existing = bars.get(leaf);
      const file = view instanceof MarkdownView ? view.file : null;
      if (!(view instanceof MarkdownView) || !file || !isExploreFile(host, file)) {
        if (existing) {
          existing.destroy();
          bars.delete(leaf);
        }
        continue;
      }
      if (existing && existing.view === view && existing.path === file.path) continue;
      if (existing) {
        existing.destroy();
        bars.delete(leaf);
      }
      bars.set(leaf, createExploreBar(host, leaf, view, file.path));
    }
  };

  const addToMenu = (menu: Menu, file: TAbstractFile | null): void => {
    if (host.scope.disposed) return;
    if (!(file instanceof TFile) || !isExploreFile(host, file)) return;
    addExploreDocMenuItems(menu, host, file);
  };

  host.scope.onWorkspace("layout-change", () => refreshAll());
  host.scope.onWorkspace("file-open", () => refreshAll());
  host.scope.onWorkspace("active-leaf-change", () => refreshAll());
  host.scope.onWorkspace("window-open", () => refreshAll());
  host.scope.onWorkspace("editor-menu", (menu, _editor, info) => addToMenu(menu, info.file));
  host.scope.onWorkspace("file-menu", (menu, file) => addToMenu(menu, file));

  const changed = host.app.metadataCache.on("changed", () => {
    if (!host.scope.disposed) refreshAll();
  });
  host.scope.cleanup(() => host.app.metadataCache.offref(changed));

  const cleanup = (): void => {
    for (const bar of bars.values()) bar.destroy();
    bars.clear();
  };
  host.scope.cleanup(cleanup);
  refreshAll();

  return cleanup;
}
