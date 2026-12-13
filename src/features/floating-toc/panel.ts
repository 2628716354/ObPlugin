/**
 * 单个 Markdown 窗格上的悬浮大纲面板（复刻 obsidian-floating-toc-plugin 的核心体验）。
 *
 * - 面板绝对定位在窗格一侧，默认只露出一列按级别缩进的小横线；指针移上去或固定后展开文字；
 * - 阅读视图 / 实时预览都监听各自的滚动容器，用 `currentMode.getScroll()` 的行号定位当前标题，
 *   并同步强调它的上级标题；
 * - 点击标题跳到对应行（源码模式同时把光标移过去）；Ctrl / Cmd + 点击折叠或展开该级目录；
 * - 面板内搜索（Alt+F）只过滤高亮，不移动光标，回车才跳转；
 * - 多窗口：DOM 一律从 `view.contentEl.ownerDocument` 创建，滚动监听挂在自己的元素上。
 */
import { MarkdownView } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import {
  activeIndexAt,
  buildOutline,
  collapsibleIndices,
  hasChildrenAt,
  hiddenFlags,
  normalizeMaxLevel,
  normalizePosition,
  normalizeWidth,
  parentIndexAt,
  searchIndices,
  type TocHeading,
} from "./core";

/** 给窗格容器加的类，使绝对定位面板以它为参照；面板销毁时移除 */
const HOST_CLASS = "obplugin-toc-host";
const ITEM_SELECTOR = ".obplugin-toc-item";

export class FloatingTocPanel {
  readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly searchBar: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchCount: HTMLElement;

  private items: HTMLElement[] = [];
  private outline: TocHeading[] = [];
  /** 被折叠的标题下标（有子标题的项）；标题结构变化时清空 */
  private collapsed = new Set<number>();
  private matches: number[] = [];
  private matchCursor = -1;
  private activeIndex = -1;
  private parentIndex = -1;
  private signature = "";
  private scrollTarget: HTMLElement | null = null;
  private rafId = 0;
  private searchOpen = false;
  /** 命令手动固定的状态；null 表示跟随设置里的「启动时固定」 */
  private pinnedOverride: boolean | null = null;
  private destroyed = false;

  constructor(
    private readonly host: FeatureHost,
    private readonly view: MarkdownView,
  ) {
    const doc = view.contentEl.ownerDocument;

    this.root = doc.createElement("div");
    this.root.className = "obplugin-toc";
    this.root.dataset.position = "left";

    this.searchBar = doc.createElement("div");
    this.searchBar.className = "obplugin-toc-search";
    this.searchBar.hidden = true;

    this.searchInput = doc.createElement("input");
    this.searchInput.type = "text";
    this.searchInput.className = "obplugin-toc-search-input";
    this.searchInput.placeholder = "搜索标题";
    this.searchInput.spellcheck = false;

    this.searchCount = doc.createElement("span");
    this.searchCount.className = "obplugin-toc-search-count";

    this.list = doc.createElement("div");
    this.list.className = "obplugin-toc-list";
    this.list.setAttribute("role", "tree");

    this.searchBar.append(this.searchInput, this.searchCount);
    this.root.append(this.searchBar, this.list);
    this.list.addEventListener("click", this.onListClick);
    this.searchInput.addEventListener("input", this.onSearchInput);
    this.searchInput.addEventListener("keydown", this.onSearchKeydown);
  }

  get isDestroyed(): boolean {
    return this.destroyed;
  }

  /** 面板绑定的视图；窗格重建成新的 MarkdownView 时据此判断需要重挂 */
  get markdownView(): MarkdownView {
    return this.view;
  }

  /** 挂到窗格容器上；重复调用只做一次重新插入 */
  mount(): void {
    if (this.destroyed) return;
    const contentEl = this.view.contentEl;
    contentEl.classList.add(HOST_CLASS);
    if (this.root.parentElement !== contentEl) contentEl.append(this.root);
    this.attachScroll();
  }

  /** 按当前文件与设置重绘；标题结构没变时只刷新行号，避免每次保存都重建 DOM */
  refresh(): void {
    if (this.destroyed) return;
    const contentEl = this.view.contentEl;
    if (!contentEl.isConnected) return;
    const file = this.view.file;
    if (!file) {
      this.root.hidden = true;
      return;
    }
    this.mount();

    const headings = this.host.app.metadataCache.getFileCache(file)?.headings;
    const settings = this.host.settings.floatingToc;
    const outline = buildOutline(headings, normalizeMaxLevel(settings?.maxLevel));
    const signature = outline.map((heading) => `${heading.level}|${heading.text}`).join("\n");

    if (signature !== this.signature) {
      this.signature = signature;
      this.collapsed.clear();
      this.outline = outline;
      this.rebuild();
    } else {
      this.outline = outline;
      outline.forEach((heading, index) => {
        const item = this.items[index];
        if (item) item.dataset.line = String(heading.line);
      });
    }

    this.root.hidden = outline.length === 0;
    this.applySettings();
    this.applyCollapsed();
    if (outline.length > 0) this.syncActive();
  }

  /** 命令：固定 / 取消固定（只影响当前窗格，不写设置） */
  togglePinned(): boolean {
    if (this.destroyed) return false;
    const pinned = !this.root.classList.contains("is-pinned");
    this.pinnedOverride = pinned;
    this.root.classList.toggle("is-pinned", pinned);
    if (pinned) this.syncActive();
    return pinned;
  }

  /** 设置变化时让「启动时固定」重新生效（丢掉命令的临时覆盖） */
  resetPinned(): void {
    this.pinnedOverride = null;
  }

  /** 命令：显示 / 隐藏当前窗格的面板；返回是否可见 */
  toggleVisible(): boolean {
    if (this.destroyed) return false;
    return !this.root.classList.toggle("is-hidden");
  }

  /** 命令：展开 / 收起面板内搜索框 */
  toggleSearch(): void {
    if (this.destroyed || this.outline.length === 0) return;
    if (this.searchOpen) {
      this.closeSearch();
      return;
    }
    this.searchOpen = true;
    this.searchBar.hidden = false;
    this.root.classList.add("is-searching");
    this.applyCollapsed();
    this.searchInput.focus();
    this.searchInput.select();
    this.runSearch();
  }

  /** 当前窗格对应的文件路径（没有文件时为 null） */
  get filePath(): string | null {
    return this.view.file?.path ?? null;
  }

  /**
   * 命令：一键折叠 / 展开全部层级；没有可折叠项时返回 false。
   * 折叠状态看 `isAllCollapsed()`。
   */
  toggleCollapseAll(): boolean {
    if (this.destroyed) return false;
    const collapsible = collapsibleIndices(this.outline);
    if (collapsible.length === 0) return false;
    const allCollapsed = collapsible.every((index) => this.collapsed.has(index));
    this.collapsed = allCollapsed ? new Set() : new Set(collapsible);
    this.applyCollapsed();
    return true;
  }

  /** 所有可折叠项是否都处于折叠状态 */
  isAllCollapsed(): boolean {
    const collapsible = collapsibleIndices(this.outline);
    return collapsible.length > 0 && collapsible.every((index) => this.collapsed.has(index));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.detachScroll();
    if (this.rafId) {
      this.root.ownerDocument.defaultView?.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.list.removeEventListener("click", this.onListClick);
    this.searchInput.removeEventListener("input", this.onSearchInput);
    this.searchInput.removeEventListener("keydown", this.onSearchKeydown);
    this.root.remove();
    this.view.contentEl.classList.remove(HOST_CLASS);
  }

  /* ------------------------------------------------------------ 渲染 */

  private rebuild(): void {
    const doc = this.root.ownerDocument;
    const fragment = doc.createDocumentFragment();
    this.items = [];
    this.outline.forEach((heading, index) => {
      const item = doc.createElement("div");
      item.className = "obplugin-toc-item";
      item.dataset.level = String(heading.level);
      item.dataset.line = String(heading.line);
      item.dataset.index = String(index);
      item.setAttribute("role", "treeitem");

      const mark = doc.createElement("span");
      mark.className = "obplugin-toc-mark";
      const text = doc.createElement("span");
      text.className = "obplugin-toc-text";
      text.textContent = heading.text;

      item.append(mark, text);
      this.items.push(item);
      fragment.append(item);
    });
    this.list.replaceChildren(fragment);
    this.activeIndex = -1;
    this.parentIndex = -1;
    this.matches = [];
    this.matchCursor = -1;
    if (this.searchOpen) this.runSearch();
  }

  private applySettings(): void {
    const settings = this.host.settings.floatingToc;
    this.root.dataset.position = normalizePosition(settings?.position);
    this.root.style.setProperty("--obplugin-toc-width", `${normalizeWidth(settings?.width)}rem`);
    const pinned = this.pinnedOverride ?? settings?.pinned === true;
    this.root.classList.toggle("is-pinned", pinned);
    this.root.classList.toggle("no-parent", settings?.highlightParent === false);
  }

  private applyCollapsed(): void {
    // 搜索时临时展开全部，否则命中的标题可能藏在折叠的父级里
    const searching = this.searchOpen && this.searchInput.value.trim().length > 0;
    const hidden = searching
      ? new Array<boolean>(this.outline.length).fill(false)
      : hiddenFlags(this.outline, this.collapsed);
    this.items.forEach((item, index) => {
      if (!this.outline[index]) return;
      const children = hasChildrenAt(this.outline, index);
      const collapsed = children && this.collapsed.has(index);
      item.hidden = hidden[index] === true;
      item.classList.toggle("has-children", children);
      item.classList.toggle("is-collapsed", collapsed);
      item.setAttribute("aria-expanded", children ? String(!collapsed) : "false");
    });
  }

  /* ------------------------------------------------------------ 滚动同步 */

  private findScrollContainer(): HTMLElement | null {
    const contentEl = this.view.contentEl;
    if (this.view.getMode() === "preview") {
      return contentEl.querySelector<HTMLElement>(".markdown-preview-view");
    }
    return (
      contentEl.querySelector<HTMLElement>(".cm-scroller") ??
      contentEl.querySelector<HTMLElement>(".markdown-preview-view")
    );
  }

  private attachScroll(): void {
    const target = this.findScrollContainer();
    if (target === this.scrollTarget) return;
    this.detachScroll();
    if (!target) return;
    this.scrollTarget = target;
    target.addEventListener("scroll", this.onScroll, { passive: true });
  }

  private detachScroll(): void {
    if (!this.scrollTarget) return;
    this.scrollTarget.removeEventListener("scroll", this.onScroll);
    this.scrollTarget = null;
  }

  private readonly onScroll = (): void => {
    if (this.destroyed || this.rafId) return;
    const win = this.root.ownerDocument.defaultView;
    if (!win) {
      this.syncActive();
      return;
    }
    this.rafId = win.requestAnimationFrame(() => {
      this.rafId = 0;
      this.syncActive();
    });
  };

  private syncActive(): void {
    if (this.destroyed || this.outline.length === 0) return;
    let line = 0;
    try {
      line = Number(this.view.currentMode.getScroll() ?? 0);
    } catch {
      return;
    }
    const index = Math.max(0, activeIndexAt(this.outline, line));
    this.setActive(index);
  }

  private setActive(index: number): void {
    const highlightParent = this.host.settings.floatingToc?.highlightParent !== false;
    const parent = highlightParent ? parentIndexAt(this.outline, index) : -1;
    if (index === this.activeIndex && parent === this.parentIndex) return;

    this.items[this.activeIndex]?.classList.remove("is-active");
    this.items[this.parentIndex]?.classList.remove("is-parent");
    this.activeIndex = index;
    this.parentIndex = parent;
    this.items[index]?.classList.add("is-active");
    if (parent >= 0) this.items[parent]?.classList.add("is-parent");
    this.scrollItemIntoView(index);
  }

  private scrollItemIntoView(index: number): void {
    const item = this.items[index];
    if (!item || item.hidden) return;
    const list = this.list;
    const padding = 8;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top - padding < list.scrollTop) {
      list.scrollTop = Math.max(0, top - padding);
    } else if (bottom + padding > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom + padding - list.clientHeight;
    }
  }

  /* ------------------------------------------------------------ 交互 */

  private readonly onListClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest<HTMLElement>(ITEM_SELECTOR);
    if (!item || !this.list.contains(item)) return;
    const index = Number(item.dataset.index);
    if (!Number.isInteger(index) || !this.outline[index]) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      this.toggleCollapse(index);
      return;
    }
    this.jump(index);
  };

  private toggleCollapse(index: number): void {
    // 没有子标题的项没有可折叠内容，Ctrl+点击退回普通跳转
    if (!hasChildrenAt(this.outline, index)) {
      this.jump(index);
      return;
    }
    if (this.collapsed.has(index)) this.collapsed.delete(index);
    else this.collapsed.add(index);
    this.applyCollapsed();
  }

  /** 跳到标题所在行：源码模式把光标一起移过去，阅读视图只滚动 */
  private jump(index: number): void {
    const heading = this.outline[index];
    if (!heading) return;
    try {
      if (this.view.getMode() === "source") {
        this.view.editor.setCursor({ line: heading.line, ch: 0 });
      }
      this.view.currentMode.applyScroll(heading.line);
    } catch (error) {
      console.warn("[obplugin] 悬浮大纲跳转失败", error);
      return;
    }
    this.setActive(index);
  }

  /* ------------------------------------------------------------ 搜索 */

  private readonly onSearchInput = (): void => {
    this.runSearch();
  };

  private readonly onSearchKeydown = (event: KeyboardEvent): void => {
    // 中文输入法候选未确认时不要抢键（Safari 的 compositionend 也可能晚于 Enter）
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      this.closeSearch();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (this.matchCursor >= 0) {
        const index = this.matches[this.matchCursor];
        this.closeSearch();
        this.jump(index);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.moveMatch(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.moveMatch(-1);
    }
  };

  private runSearch(): void {
    this.matches = searchIndices(this.outline, this.searchInput.value);
    this.matchCursor = this.matches.length > 0 ? 0 : -1;
    this.applySearchMarks();
    this.applyCollapsed();
    if (this.matchCursor >= 0) this.scrollItemIntoView(this.matches[this.matchCursor]);
  }

  private moveMatch(delta: number): void {
    if (this.matches.length === 0) return;
    this.matchCursor = (this.matchCursor + delta + this.matches.length) % this.matches.length;
    this.applySearchMarks();
    this.scrollItemIntoView(this.matches[this.matchCursor]);
  }

  private applySearchMarks(): void {
    this.items.forEach((item) => item.classList.remove("is-match", "is-match-current"));
    this.matches.forEach((index) => this.items[index]?.classList.add("is-match"));
    const current = this.matches[this.matchCursor];
    if (current !== undefined) this.items[current]?.classList.add("is-match-current");
    this.searchCount.textContent =
      this.matches.length > 0 ? `${this.matchCursor + 1}/${this.matches.length}` : "0";
  }

  private closeSearch(): void {
    if (!this.searchOpen) return;
    this.searchOpen = false;
    this.searchBar.hidden = true;
    this.root.classList.remove("is-searching");
    this.searchInput.value = "";
    this.matches = [];
    this.matchCursor = -1;
    this.applySearchMarks();
    this.applyCollapsed();
  }
}
