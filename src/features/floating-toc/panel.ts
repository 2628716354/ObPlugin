/**
 * 单个 Markdown 窗格上的悬浮大纲面板（复刻 obsidian-floating-toc-plugin 的核心体验）。
 *
 * - 未固定时只露一列小横线，指针移上去展开；固定后成为窗格左侧（或右侧）的一列目录，
 *   正文自动让开（`.obplugin-toc-reserve-left/right`），布局和原插件一致；
 * - 顶部工具栏：固定、搜索、回到顶部、跳到末尾、复制目录、折叠 / 展开全部；
 * - 阅读视图 / 实时预览都监听各自的滚动容器，用 `currentMode.getScroll()` 的行号定位当前标题，
 *   并同步强调它的上级标题；
 * - 点击标题跳到对应行（源码模式同时把光标移过去）；点父级前的箭头或 Ctrl / Cmd + 点击折叠目录；
 * - 面板内搜索（Alt+F）：空格分词、命中字高亮，只过滤高亮不移动光标，回车才跳转；
 *   面板获得焦点后直接打字也会打开搜索框；
 * - `[[链接]]` 只显示文字，点链接文字打开链接，点行的其它位置仍是跳到标题；
 * - 多窗口：DOM 一律从 `view.contentEl.ownerDocument` 创建，滚动监听挂在自己的元素上。
 */
import { MarkdownView, Notice, setIcon } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { attachTooltip } from "../../core/ui/tooltip";
import {
  activeIndexAt,
  buildOutline,
  collapseExceptPath,
  collapsibleIndices,
  hasChildrenAt,
  hiddenFlags,
  normalizeFontSize,
  normalizeMaxLevel,
  normalizePosition,
  normalizeWidth,
  parentIndexAt,
  searchIndices,
  splitHighlight,
  type HighlightSegment,
  type TocHeading,
} from "./core";

/** 给窗格容器加的类，使绝对定位面板以它为参照；面板销毁时移除 */
const HOST_CLASS = "obplugin-toc-host";
const RESERVE_LEFT_CLASS = "obplugin-toc-reserve-left";
const RESERVE_RIGHT_CLASS = "obplugin-toc-reserve-right";
const RESERVE_VAR = "--obplugin-toc-reserve";
/** 面板贴左边（left: 0）+ 与正文之间留 16px 间隙（与 styles.css 里的左右内边距对应） */
const RESERVE_EXTRA = 16;
/** 指针离开面板后延迟收起，跨「工具栏 ↔ 面板」的空隙时不会闪断 */
const HOVER_CLOSE_DELAY = 180;
const ITEM_SELECTOR = ".obplugin-toc-item";
const CARET_SELECTOR = ".obplugin-toc-caret";
const LINK_SELECTOR = ".obplugin-toc-link";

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
  /** 跳转后的静默窗口：编辑器还在滚动，期间不改高亮 */
  private suppressSyncUntil = 0;
  private searchOpen = false;
  /** 未固定时的悬停展开态（由 JS 控制，离开后延迟 180ms 再收起） */
  private hoverOpen = false;
  private hoverTimer = 0;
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
    // 面板可聚焦：获得焦点后直接打字进搜索、←/→ 折叠当前层级
    this.root.tabIndex = -1;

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
    this.root.addEventListener("mouseenter", this.onPointerEnter);
    this.root.addEventListener("mouseleave", this.onPointerLeave);
    this.root.addEventListener("keydown", this.onRootKeydown);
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
    this.openSearch("");
  }

  /** 打开搜索框；seed 是以「直接打字」方式触发时带进来的第一个字符 */
  private openSearch(seed: string): void {
    if (this.destroyed) return;
    this.searchOpen = true;
    this.searchBar.hidden = false;
    this.root.classList.add("is-searching");
    this.searchInput.value = seed;
    this.applyCollapsed();
    this.searchInput.focus();
    if (seed) {
      this.searchInput.setSelectionRange(seed.length, seed.length);
    } else {
      this.searchInput.select();
    }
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
    if (this.hoverTimer && win) win.clearTimeout(this.hoverTimer);
    this.hoverTimer = 0;
    this.list.removeEventListener("click", this.onListClick);
    this.searchInput.removeEventListener("input", this.onSearchInput);
    this.searchInput.removeEventListener("keydown", this.onSearchKeydown);
    this.root.removeEventListener("mouseenter", this.onPointerEnter);
    this.root.removeEventListener("mouseleave", this.onPointerLeave);
    this.root.removeEventListener("keydown", this.onRootKeydown);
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
      // 可聚焦（不进入 Tab 序列）：聚焦后 ←/→ 折叠、直接打字进搜索
      item.tabIndex = -1;

      const mark = doc.createElement("span");
      mark.className = "obplugin-toc-mark";

      const caret = doc.createElement("span");
      caret.className = "obplugin-toc-caret";

      const text = doc.createElement("span");
      text.className = "obplugin-toc-text";
      this.fillText(text, heading);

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

  /**
   * 把标题分段渲染进文字容器：链接段单独包一层（点击打开链接），
   * 搜索时再把命中的字包上高亮；普通文字直接是文本节点。
   */
  private fillText(container: HTMLElement, heading: TocHeading): void {
    const doc = container.ownerDocument;
    const query = this.searchOpen ? this.searchInput.value.trim() : "";
    const nodes: Node[] = [];
    for (const segment of heading.segments) {
      const pieces: HighlightSegment[] = query
        ? splitHighlight(segment.text, query)
        : [{ text: segment.text, hit: false }];
      for (const piece of pieces) {
        if (!piece.text) continue;
        if (segment.href && !piece.hit) {
          const link = doc.createElement("span");
          link.className = "obplugin-toc-link";
          link.dataset.href = segment.href;
          link.textContent = piece.text;
          nodes.push(link);
        } else if (piece.hit) {
          const hit = doc.createElement("span");
          hit.className = "obplugin-toc-hit";
          hit.textContent = piece.text;
          nodes.push(hit);
        } else {
          nodes.push(doc.createTextNode(piece.text));
        }
      }
    }
    container.replaceChildren(...nodes);
  }

  /** 搜索词变化时重画每行文字，让命中字跟着更新 */
  private refreshSearchText(): void {
    this.items.forEach((item, index) => {
      const heading = this.outline[index];
      const text = item.querySelector<HTMLElement>(".obplugin-toc-text");
      if (heading && text) this.fillText(text, heading);
    });
  }

  private applySettings(): void {
    const settings = this.host.settings.floatingToc;
    this.root.dataset.position = normalizePosition(settings?.position);
    this.root.style.setProperty("--obplugin-toc-width", `${normalizeWidth(settings?.width)}rem`);
    this.root.style.setProperty("--obplugin-toc-font-size", `${normalizeFontSize(settings?.fontSize)}rem`);
    this.applyPinnedState();
    this.root.classList.toggle("no-parent", settings?.highlightParent === false);
    this.root.classList.toggle("is-themed", settings?.headingStyle === true);
    this.root.classList.toggle("has-guides", settings?.indentGuides === true);
    this.root.classList.toggle("is-wrapped", settings?.wrapTitles === true);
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
    // 刚点完目录：编辑器还在滚动，这期间的 getScroll() 是旧位置，先别改高亮
    if (this.destroyed || this.outline.length === 0) return;
    if (Date.now() < this.suppressSyncUntil) return;
    let line = 0;
    try {
      line = Number(this.view.currentMode.getScroll() ?? 0);
    } catch {
      return;
    }
    if (!Number.isFinite(line)) return;
    // 不要加行容差：两个标题紧挨着时（H3 下一行就是 H4），+1 会把高亮推到下一个标题，
    // 看起来就像光标停在上一行、大纲却选中了下一项
    const index = Math.max(0, this.previewActiveIndex() ?? activeIndexAt(this.outline, line));
    this.setActive(index);
    this.syncPathCollapse(index);
  }

  /**
   * 「只展开当前标题」：把不在当前分支上的层级自动收起。
   * 先比集合，相同就不动 DOM，避免每次滚动都重排一遍目录。
   */
  private syncPathCollapse(index: number): void {
    if (this.host.settings.floatingToc?.currentPathOnly !== true) return;
    const target = collapseExceptPath(this.outline, index);
    if (target.size === this.collapsed.size) {
      let same = true;
      for (const item of target) {
        if (!this.collapsed.has(item)) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    this.collapsed = target;
    this.applyCollapsed();
  }

  /**
   * 阅读视图下按 DOM 里标题的实际位置找当前项。
   * 预览里全文都已渲染时，直接量每个标题的 top 比 getScroll() 的行号更准；
   * 但阅读视图可能只渲染视口附近的章节（虚拟化），这时渲染数与大纲对不上，
   * 按下标映射会整体错位，因此数量不一致时退回 getScroll() 的行号。
   */
  private previewActiveIndex(): number | null {
    if (this.view.getMode() !== "preview") return null;
    const container = this.view.contentEl.querySelector<HTMLElement>(".markdown-preview-view");
    if (!container) return null;
    const limit = normalizeMaxLevel(this.host.settings.floatingToc?.maxLevel);
    const elements = Array.from(
      container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
    ).filter((element) => {
      if (element.classList.contains("inline-title")) return false;
      if (element.closest(".markdown-embed")) return false;
      return Number(element.tagName.slice(1)) <= limit;
    });
    if (elements.length === 0) return null;
    // 渲染出的标题数必须与大纲完全一致，否则说明有章节被虚拟化 / 隐藏，别硬映射
    if (elements.length !== this.outline.length) return null;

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
   * 实时预览 / 源码不在这里处理：`getScroll()` 给出的行号足够定位，
   * 额外的 DOM 匹配在跳转瞬间反而会抓到还没滚走的相邻父级标题。
   */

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

  private readonly onPointerEnter = (): void => {
    if (this.destroyed) return;
    this.cancelHoverClose();
    const win = this.root.ownerDocument.defaultView;
    // 触屏没有悬停：不要让「点一下」顺手展开整块面板
    if (win && typeof win.matchMedia === "function" && !win.matchMedia("(hover: hover)").matches) {
      return;
    }
    if (this.hoverOpen) return;
    this.hoverOpen = true;
    this.root.classList.add("is-hover");
  };

  private readonly onPointerLeave = (): void => {
    if (this.destroyed) return;
    this.cancelHoverClose();
    const win = this.root.ownerDocument.defaultView;
    if (!win) {
      this.closeHover();
      return;
    }
    // 延迟收起：从面板移到工具栏、或指针短暂划出边界时不会闪断
    this.hoverTimer = win.setTimeout(() => {
      this.hoverTimer = 0;
      this.closeHover();
    }, HOVER_CLOSE_DELAY);
  };

  private cancelHoverClose(): void {
    if (!this.hoverTimer) return;
    this.root.ownerDocument.defaultView?.clearTimeout(this.hoverTimer);
    this.hoverTimer = 0;
  }

  private closeHover(): void {
    if (!this.hoverOpen) return;
    this.hoverOpen = false;
    this.root.classList.remove("is-hover");
  }

  /** 面板聚焦时的键盘操作：←/→ 收起 / 展开当前层级，可打印字符直接进搜索 */
  private readonly onRootKeydown = (event: KeyboardEvent): void => {
    if (this.destroyed || event.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    // 搜索框里的按键留给搜索自己处理
    if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      this.collapseFocused();
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      this.expandFocused();
      return;
    }
    if (event.key.length === 1 && !/\s/.test(event.key)) {
      event.preventDefault();
      this.openSearch(event.key);
    }
  };

  /** 当前获得焦点的目录项；没有焦点项时退回滚动高亮的那一项 */
  private focusedIndex(): number {
    const active = this.root.ownerDocument.activeElement;
    const item =
      active && typeof (active as Element).closest === "function"
        ? (active as Element).closest<HTMLElement>(ITEM_SELECTOR)
        : null;
    if (!item || !this.root.contains(item)) return this.activeIndex;
    const index = Number(item.dataset.index);
    return Number.isInteger(index) ? index : this.activeIndex;
  }

  private setExpanded(index: number, expanded: boolean): void {
    if (!hasChildrenAt(this.outline, index)) return;
    if (expanded) this.collapsed.delete(index);
    else this.collapsed.add(index);
    this.applyCollapsed();
  }

  /** ←：当前项有子标题就先收起，已经收起则收起它的父级 */
  private collapseFocused(): void {
    const index = this.focusedIndex();
    if (index < 0) return;
    if (hasChildrenAt(this.outline, index) && !this.collapsed.has(index)) {
      this.setExpanded(index, false);
      return;
    }
    const parent = parentIndexAt(this.outline, index);
    if (parent >= 0) this.setExpanded(parent, false);
  }

  private expandFocused(): void {
    const index = this.focusedIndex();
    if (index < 0) return;
    this.setExpanded(index, true);
  }

  private readonly onListClick = (event: MouseEvent): void => {
    const target = event.target as Element | null;
    // 不能用 instanceof Element：弹窗（popout）里的节点属于另一个 window
    if (!target || typeof target.closest !== "function") return;
    const item = target.closest<HTMLElement>(ITEM_SELECTOR);
    if (!item || !this.list.contains(item)) return;
    const index = Number(item.dataset.index);
    if (!Number.isInteger(index) || !this.outline[index]) return;
    event.preventDefault();

    // 标题里的链接：点链接文字打开链接，点行的其它位置仍是跳到标题
    const link = target.closest<HTMLElement>(LINK_SELECTOR);
    if (link?.dataset.href) {
      event.stopPropagation();
      this.openHeadingLink(link.dataset.href, event);
      return;
    }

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

  /**
   * 打开标题里的链接：外部地址交给浏览器，双链走 Obsidian 的 openLinkText。
   * Ctrl / Cmd / 中键在新标签页打开，其余在当前窗格导航。
   */
  private openHeadingLink(href: string, event: MouseEvent): void {
    if (!href) return;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(href)) {
      this.root.ownerDocument.defaultView?.open(href, "_blank");
      return;
    }
    const newLeaf = event.ctrlKey || event.metaKey || event.button === 1;
    void this.host.app.workspace.openLinkText(href, this.filePath ?? "", newLeaf);
  }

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
    // 静默一小段时间：applyScroll 会触发滚动事件，此刻的 getScroll() 可能还是旧位置，
    // 若立刻同步会把刚点亮的高亮改回上一项（表现为第一次点没反应、再点一次才对）
    this.suppressSyncUntil = Date.now() + 320;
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
    this.refreshSearchText();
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
    this.refreshSearchText();
    this.applySearchMarks();
    this.applyCollapsed();
  }
}
