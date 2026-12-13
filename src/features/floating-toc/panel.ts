/**
 * 单个 Markdown 窗格上的悬浮大纲面板（复刻 obsidian-floating-toc-plugin 的核心体验）。
 *
 * - 未固定时只露一列小横线，指针移上去展开；固定后成为窗格左侧（或右侧）的一列目录，
 *   正文自动让开（`.obplugin-toc-reserve-left/right`），布局和原插件一致；
 * - 顶部工具栏：固定、搜索、回到顶部、跳到末尾、复制目录、折叠 / 展开全部；
 * - 阅读视图 / 实时预览都监听各自的滚动容器，用 `currentMode.getScroll()` 的行号定位当前标题，
 *   并同步强调它的上级标题；
 * - 点击标题跳到对应行（源码模式同时把光标移过去）；点父级前的箭头或 Ctrl / Cmd + 点击折叠目录；
 * - 面板内搜索（Alt+F）只过滤高亮，不移动光标，回车才跳转；
 * - 多窗口：DOM 一律从 `view.contentEl.ownerDocument` 创建，滚动监听挂在自己的元素上。
 */
import { MarkdownView, Notice, setIcon } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { attachTooltip } from "../../core/ui/tooltip";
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
const RESERVE_LEFT_CLASS = "obplugin-toc-reserve-left";
const RESERVE_RIGHT_CLASS = "obplugin-toc-reserve-right";
const RESERVE_VAR = "--obplugin-toc-reserve";
/** 面板贴左边（left: 0）+ 与正文之间留 16px 间隙（与 styles.css 里的左右内边距对应） */
const RESERVE_EXTRA = 16;
const ITEM_SELECTOR = ".obplugin-toc-item";
const CARET_SELECTOR = ".obplugin-toc-caret";

export class FloatingTocPanel {
  readonly root: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly pinButton: HTMLElement;
  private readonly collapseButton: HTMLElement;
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
  private reserveRaf = 0;
  private searchOpen = false;
  /** 工具栏「折叠全部」图标当前是否处于全折叠态，避免每次重绘都重设 SVG */
  private collapseIconAll = false;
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

    this.toolbar = doc.createElement("div");
    this.toolbar.className = "obplugin-toc-toolbar";
    this.pinButton = this.createToolbarButton(doc, "pin", "固定 / 取消固定", () => {
      this.togglePinned();
    });
    this.collapseButton = this.createToolbarButton(doc, "chevron-down", "折叠 / 展开全部标题", () => {
      this.toggleCollapseAll();
    });
    this.toolbar.append(
      this.pinButton,
      this.createToolbarButton(doc, "search", "搜索标题", () => this.toggleSearch()),
      this.createToolbarButton(doc, "chevrons-up", "回到顶部", () => this.scrollToEdge("top")),
      this.createToolbarButton(doc, "chevrons-down", "跳到末尾", () => this.scrollToEdge("bottom")),
      this.createToolbarButton(doc, "copy", "复制目录到剪贴板", () => void this.copyToc()),
      this.collapseButton,
    );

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
    this.root.append(this.toolbar, this.searchBar, this.list);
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

  /** 当前窗格对应的文件路径（没有文件时为 null） */
  get filePath(): string | null {
    return this.view.file?.path ?? null;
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
      this.scheduleReserve();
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
    this.applyPinnedState();
    if (pinned) this.syncActive();
    this.scheduleReserve();
    return pinned;
  }

  /** 设置变化时让「启动时固定」重新生效（丢掉命令的临时覆盖） */
  resetPinned(): void {
    this.pinnedOverride = null;
  }

  /** 命令：显示 / 隐藏当前窗格的面板；返回是否可见 */
  toggleVisible(): boolean {
    if (this.destroyed) return false;
    const visible = !this.root.classList.toggle("is-hidden");
    this.scheduleReserve();
    return visible;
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
    const win = this.root.ownerDocument.defaultView;
    if (this.rafId && win) win.cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (this.reserveRaf && win) win.cancelAnimationFrame(this.reserveRaf);
    this.reserveRaf = 0;
    this.list.removeEventListener("click", this.onListClick);
    this.searchInput.removeEventListener("input", this.onSearchInput);
    this.searchInput.removeEventListener("keydown", this.onSearchKeydown);
    this.root.remove();
    const contentEl = this.view.contentEl;
    contentEl.classList.remove(HOST_CLASS, RESERVE_LEFT_CLASS, RESERVE_RIGHT_CLASS);
    contentEl.style.removeProperty(RESERVE_VAR);
  }

  /* ------------------------------------------------------------ 工具栏 */

  private createToolbarButton(
    doc: Document,
    icon: string,
    label: string,
    onClick: () => void,
  ): HTMLElement {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "obplugin-toc-button";
    setIcon(button, icon);
    attachTooltip(button, label);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private scrollToEdge(edge: "top" | "bottom"): void {
    try {
      const line = edge === "top" ? 0 : Math.max(0, this.view.editor.lineCount() - 1);
      this.view.currentMode.applyScroll(line);
    } catch (error) {
      console.warn("[obplugin] 悬浮大纲滚动到底 / 顶失败", error);
    }
  }

  /** 复制成 Markdown 列表（每级缩进 4 空格、标题为块引用双链），贴回笔记即可用 */
  private async copyToc(): Promise<void> {
    if (this.outline.length === 0) return;
    const text = this.outline
      .map((heading) => `${"    ".repeat(heading.level - 1)}- [[#${heading.text}]]`)
      .join("\n");
    const clipboard = this.root.ownerDocument.defaultView?.navigator.clipboard;
    if (!clipboard) {
      new Notice("当前环境不支持剪贴板");
      return;
    }
    try {
      await clipboard.writeText(text);
      new Notice("已复制目录（Markdown 列表）");
    } catch (error) {
      console.warn("[obplugin] 复制目录失败", error);
      new Notice("复制目录失败");
    }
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

      const caret = doc.createElement("span");
      caret.className = "obplugin-toc-caret";

      const text = doc.createElement("span");
      text.className = "obplugin-toc-text";
      text.textContent = heading.text;

      const badge = doc.createElement("span");
      badge.className = "obplugin-toc-badge";
      badge.textContent = `H${heading.level}`;

      item.append(mark, caret, text, badge);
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
    this.applyPinnedState();
    this.root.classList.toggle("no-parent", settings?.highlightParent === false);
    this.scheduleReserve();
  }

  private applyPinnedState(): void {
    const settings = this.host.settings.floatingToc;
    const pinned = this.pinnedOverride ?? settings?.pinned === true;
    this.root.classList.toggle("is-pinned", pinned);
    this.pinButton.classList.toggle("is-on", pinned);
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
    this.updateCollapseIcon();
    this.scheduleReserve();
  }

  /** 全部折叠后把工具栏按钮换成「向右」，表示再点一次是展开 */
  private updateCollapseIcon(): void {
    if (this.destroyed) return;
    const all = this.isAllCollapsed();
    if (all === this.collapseIconAll) return;
    this.collapseIconAll = all;
    setIcon(this.collapseButton, all ? "chevron-right" : "chevron-down");
  }

  /**
   * 固定时把面板宽度让给正文：给 contentEl 加 padding（CSS 读 `--obplugin-toc-reserve`），
   * 面板绝对定位正好落在让出来的这一列里。
   */
  private scheduleReserve(): void {
    if (this.destroyed) return;
    const win = this.root.ownerDocument.defaultView;
    if (!win) {
      this.applyReserve();
      return;
    }
    if (this.reserveRaf) return;
    this.reserveRaf = win.requestAnimationFrame(() => {
      this.reserveRaf = 0;
      this.applyReserve();
    });
  }

  private applyReserve(): void {
    if (this.destroyed) return;
    const contentEl = this.view.contentEl;
    const pinned =
      this.root.classList.contains("is-pinned") &&
      !this.root.hidden &&
      !this.root.classList.contains("is-hidden") &&
      this.outline.length > 0;
    const onRight = this.root.dataset.position === "right";
    contentEl.classList.toggle(RESERVE_LEFT_CLASS, pinned && !onRight);
    contentEl.classList.toggle(RESERVE_RIGHT_CLASS, pinned && onRight);
    if (!pinned) {
      contentEl.style.removeProperty(RESERVE_VAR);
      return;
    }
    const width = Math.ceil(this.root.getBoundingClientRect().width);
    contentEl.style.setProperty(RESERVE_VAR, `${width + RESERVE_EXTRA}px`);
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
    if (!Number.isFinite(line)) return;
    let index = this.previewActiveIndex() ?? activeIndexAt(this.outline, line);
    // 实时预览 / 源码：getScroll() 在 callout 这类嵌套块里也可能只报外层起始行，
    // 视口顶部已经露出内部标题时，按「行号附近 + 级别 + 文字」再校正一次
    const corrected = this.editViewActiveIndex(index);
    if (corrected !== null) index = corrected;
    this.setActive(Math.max(0, index));
  }

  /**
   * 阅读视图下按 DOM 里标题的实际位置找当前项。
   * 预览里全文都已渲染，直接量每个标题的 top 比 getScroll() 的行号更准；
   * 渲染结果与大纲按「级别 + 顺序」对齐，容忍嵌入笔记 / 隐藏标题造成的数量差。
   */
  private previewActiveIndex(): number | null {
    if (this.view.getMode() !== "preview") return null;
    const container = this.view.contentEl.querySelector<HTMLElement>(".markdown-preview-view");
    if (!container) return null;
    const elements = Array.from(
      container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
    ).filter(
      (element) =>
        !element.classList.contains("inline-title") && !element.closest(".markdown-embed"),
    );
    if (elements.length === 0) return null;

    const mapped: Array<{ element: HTMLElement; index: number }> = [];
    let cursor = 0;
    for (const element of elements) {
      const level = Number(element.tagName.slice(1));
      while (cursor < this.outline.length && this.outline[cursor].level !== level) cursor += 1;
      if (cursor >= this.outline.length) break;
      mapped.push({ element, index: cursor });
      cursor += 1;
    }
    if (mapped.length === 0) return null;

    // 阈值放宽到 48px：标题上方的外边距被滚出视口后，标题框离容器顶部还有一小段距离
    const top = container.getBoundingClientRect().top + 48;
    let found: number | null = null;
    for (const entry of mapped) {
      const rect = entry.element.getBoundingClientRect();
      // 折叠的 callout 里标题尺寸为 0，跳过，避免高亮到看不见的项
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.top > top) break;
      found = entry.index;
    }
    // 视口里还没有标题时先高亮第一个，和原插件一致
    return found ?? mapped[0].index;
  }

  /**
   * 实时预览 / 源码模式的兜底校正：只看视口顶部的标题行，
   * 在 `getScroll()` 给出的下标附近按「级别 + 文字」匹配，匹配不到就不动。
   */
  private editViewActiveIndex(lineIndex: number): number | null {
    if (this.view.getMode() !== "source") return null;
    const scroller = this.findScrollContainer();
    if (!scroller) return null;
    const top = scroller.getBoundingClientRect().top + 48;
    const lines = Array.from(scroller.querySelectorAll<HTMLElement>(".cm-line")).filter((line) =>
      /HyperMD-header-[1-6]/.test(line.className),
    );
    if (lines.length === 0) return null;
    let current: HTMLElement | null = null;
    for (const line of lines) {
      const rect = line.getBoundingClientRect();
      if (rect.height === 0) continue;
      if (rect.top > top) break;
      current = line;
    }
    if (!current) return null;
    const level = Number(/\bHyperMD-header-(\d)/.exec(current.className)?.[1] ?? 0);
    const text = normalizeHeadingText(current.textContent ?? "");
    if (level < 1 || !text) return null;
    const start = Math.max(0, lineIndex - 2);
    // 往前留 30 行：callout 这类嵌套块的起始行可能离内部标题很远
    const end = Math.min(this.outline.length - 1, lineIndex + 30);
    for (let i = start; i <= end; i++) {
      const heading = this.outline[i];
      if (heading.level === level && normalizeHeadingText(heading.text) === text) return i;
    }
    return null;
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

    // 父级前面的小箭头：直接折叠，不跳转
    if (target.closest(CARET_SELECTOR)) {
      this.toggleCollapse(index, false);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      this.toggleCollapse(index);
      return;
    }
    this.jump(index);
  };

  private toggleCollapse(index: number, fallbackJump: boolean = true): void {
    // 没有子标题的项没有可折叠内容，Ctrl+点击退回普通跳转
    if (!hasChildrenAt(this.outline, index)) {
      if (fallbackJump) this.jump(index);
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

/**
 * 标题文字归一化：去掉行首 `#`、结尾 `#`、强调符号、双向链接与 Markdown 链接语法，
 * 让编辑器里的原始行和 metadataCache 里的标题能对上（编辑器 DOM 会保留未渲染的标记）。
 */
function normalizeHeadingText(text: string): string {
  return text
    .replace(/^\s*#{1,6}\s*/, "")
    .replace(/\s*#+\s*$/, "")
    .replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_~`]/g, "")
    .replace(/\u200b/g, "")
    .trim();
}
