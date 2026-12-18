/**
 * 「悬浮大纲」功能入口：为每个 Markdown 窗格挂一块悬浮目录面板。
 *
 * - 阅读视图 / 实时预览都能用，随滚动高亮当前标题与上级标题；
 * - 点击标题跳到对应行，Ctrl / Cmd + 点击折叠该级目录；
 * - 支持弹窗（popout）多窗口：面板按窗格拆分，DOM 全部从窗格自己的 document 创建；
 * - 命令：固定 / 显隐 / 左右切换 / 折叠全部 / 搜索标题（默认 Alt+F）。
 */
import { MarkdownView, type WorkspaceLeaf } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { normalizePosition, TOC_REFRESH_EVENT } from "./core";
import { FloatingTocPanel } from "./panel";
import { floatingTocSettingsCard } from "./settings-card";

import { Notice } from "../../core/ui/notice";
const PIN_COMMAND = "floating-toc-toggle-pin";
const VISIBLE_COMMAND = "floating-toc-toggle-visible";
const SIDE_COMMAND = "floating-toc-toggle-side";
const FOLD_COMMAND = "floating-toc-toggle-fold";
const SEARCH_COMMAND = "floating-toc-search";

/** 窗格 → 面板；窗格关闭或不再显示 Markdown 时销毁 */
type PanelMap = Map<WorkspaceLeaf, FloatingTocPanel>;

function register(host: FeatureHost): FeatureRegistration {
  const panels: PanelMap = new Map();

  const panelFor = (leaf: WorkspaceLeaf): FloatingTocPanel | null => {
    if (!(leaf.view instanceof MarkdownView)) return null;
    const view = leaf.view;
    if (!view.file) return null;
    const existing = panels.get(leaf);
    if (existing && !existing.isDestroyed && existing.markdownView === view) return existing;
    if (existing) {
      existing.destroy();
      panels.delete(leaf);
    }
    const panel = new FloatingTocPanel(host, view);
    panels.set(leaf, panel);
    panel.mount();
    return panel;
  };

  /** 对齐当前工作区：销毁多余面板、补齐新窗格、刷新标题 */
  const refreshAll = (resetPinned: boolean): void => {
    if (host.scope.disposed) return;
    const leaves = host.app.workspace.getLeavesOfType("markdown");
    for (const [leaf, panel] of panels) {
      if (leaves.includes(leaf)) continue;
      panel.destroy();
      panels.delete(leaf);
    }
    for (const leaf of leaves) {
      const panel = panelFor(leaf);
      if (!panel) continue;
      if (resetPinned) panel.resetPinned();
      panel.refresh();
    }
  };

  const activePanel = (): FloatingTocPanel | null => {
    const view = host.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file) {
      new Notice("请先打开一篇笔记");
      return null;
    }
    return panelFor(view.leaf);
  };

  host.addCommand({
    id: PIN_COMMAND,
    name: "悬浮大纲：固定 / 取消固定",
    callback: () => {
      const panel = activePanel();
      if (!panel) return;
      new Notice(panel.togglePinned() ? "悬浮大纲已固定" : "悬浮大纲已收起为指示条");
    },
  });

  host.addCommand({
    id: VISIBLE_COMMAND,
    name: "悬浮大纲：显示 / 隐藏当前面板",
    callback: () => {
      const panel = activePanel();
      if (!panel) return;
      new Notice(panel.toggleVisible() ? "已显示悬浮大纲" : "已隐藏悬浮大纲");
    },
  });

  host.addCommand({
    id: SIDE_COMMAND,
    name: "悬浮大纲：切换左右位置",
    callback: () => {
      const settings = host.settings.floatingToc;
      settings.position = normalizePosition(settings?.position) === "left" ? "right" : "left";
      void host.saveSettings();
      refreshAll(false);
      new Notice(`悬浮大纲已移到${settings.position === "left" ? "左" : "右"}侧`);
    },
  });

  host.addCommand({
    id: FOLD_COMMAND,
    name: "悬浮大纲：折叠 / 展开全部层级",
    callback: () => {
      const panel = activePanel();
      if (!panel) return;
      const collapsible = panel.toggleCollapseAll();
      if (!collapsible) {
        new Notice("当前笔记没有可折叠的多级标题");
        return;
      }
      new Notice(panel.isAllCollapsed() ? "已折叠全部层级" : "已展开全部层级");
    },
  });

  host.addCommand({
    id: SEARCH_COMMAND,
    name: "悬浮大纲：搜索标题",
    hotkeys: [{ modifiers: ["Alt"], key: "F" }],
    callback: () => {
      activePanel()?.toggleSearch();
    },
  });

  host.scope.onWorkspace("layout-change", () => refreshAll(false));
  host.scope.onWorkspace("file-open", () => refreshAll(false));
  // 弹窗窗口打开时它自己的 document 里没有面板，靠这次对齐补上
  host.scope.onWorkspace("window-open", () => refreshAll(false));
  // 设置面板改完外观后立即生效（丢掉命令的临时固定状态，让「启动时固定」重新决定）
  host.scope.onDom(document, TOC_REFRESH_EVENT, () => refreshAll(true));

  // 标题被编辑后刷新大纲：只重画变化的那一份，其它窗格不受影响
  const changed = host.app.metadataCache.on("changed", (file) => {
    if (host.scope.disposed) return;
    for (const panel of panels.values()) {
      if (!panel.isDestroyed && panel.filePath === file.path) panel.refresh();
    }
  });
  host.scope.cleanup(() => host.app.metadataCache.offref(changed));
  host.scope.cleanup(() => {
    for (const panel of panels.values()) panel.destroy();
    panels.clear();
  });

  refreshAll(false);

  return {
    dispose: () => {
      // 撤销用未加前缀的原始 id（addCommand 会就地给 id 加前缀）
      host.removeCommand(PIN_COMMAND);
      host.removeCommand(VISIBLE_COMMAND);
      host.removeCommand(SIDE_COMMAND);
      host.removeCommand(FOLD_COMMAND);
      host.removeCommand(SEARCH_COMMAND);
      // 作用域释放时统一销毁面板
    },
  };
}

export const floatingTocFeature: FeatureModule = {
  id: "floating-toc",
  name: "悬浮大纲",
  register,
  settingsCard: floatingTocSettingsCard,
};
