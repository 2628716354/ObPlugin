/**
 * 一个悬浮编辑器窗口：标题栏 + 真实的 MarkdownView。
 *
 * 做法与 Hover Editor 相同：建一个不挂进工作区布局的 WorkspaceSplit，
 * 在里面 createLeafInParent 出真实 leaf，再把这个 split 的 DOM 塞进悬浮窗；
 * 因此窗内就是完整编辑器（可编辑、可保存、支持补全与快捷键），而不是只读渲染。
 *
 * 关闭规则：钉住后常驻；未钉住时指针离开目标与窗口、点击窗口外部、按 Esc 都会关闭。
 */
import {
  MarkdownView,
  parseLinktext,
  resolveSubpath,
  setIcon,
  TFile,
  type WorkspaceLeaf,
  type WorkspaceSplit,
} from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { attachTooltip } from "../../core/ui/tooltip";
import {
  placeHoverWindow,
  type HoverEditorModuleSettings,
  type HoverRect,
} from "./core";
import {
  attachItem,
  createDetachedSplit,
  createLeafQuietly,
  detachItem,
  dockLeafToWorkspace,
  leafParentOf,
  replaceItem,
  splitContainerEl,
} from "./internal";

/** 文档头拖拽手柄当前绑定的回调，换绑时先摘掉旧监听（元素本身保留） */
const dragHandleHandlers = new WeakMap<HTMLElement, { start: (event: DragEvent) => void }>();
/** 窗口根元素 → 窗口实例：拖拽时按 leaf 当前所在的 DOM 反查归属窗口 */
const windowOwners = new WeakMap<HTMLElement, HoverWindow>();

/** 按 leaf 内容 DOM 所在的窗口根节点反查窗口实例 */
function ownerWindowOf(leaf: WorkspaceLeaf): HoverWindow | null {
  const el = leaf.view.containerEl.closest(".obplugin-hover-window");
  return el instanceof HTMLElement ? windowOwners.get(el) ?? null : null;
}

export interface HoverWindowOptions {
  file: TFile;
  /** 原始链接文本（带 #标题 / #^块），用来解析 subpath 并滚到目标位置 */
  linkText: string;
  sourcePath: string;
  /** 悬停触发的目标元素；命令打开时为空 */
  targetEl?: HTMLElement;
  /** 命令打开时用视口中心作为锚点 */
  anchor?: HoverRect;
  pinned: boolean;
  zIndex: number;
  index: number;
  /** 直接接管一个已有 leaf（把分栏拖出来变成独立小窗），不再新建视图 */
  existingLeaf?: WorkspaceLeaf;
  /** 拖出成新窗时是否延续原窗口的文档头显隐 */
  showNavbar?: boolean;
  /** 把某一栏拖到所有悬浮窗之外时的回调：由管理在落点新建小窗 */
  onTearOut?: (leaf: WorkspaceLeaf, x: number, y: number, showNavbar: boolean) => void;
}

export class HoverWindow {
  readonly el: HTMLElement;
  readonly file: TFile;

  private readonly host: FeatureHost;
  private readonly settings: HoverEditorModuleSettings;
  private readonly linkText: string;
  private readonly doc: Document;
  private readonly win: Window;
  private readonly body: HTMLElement;
  /** 拖拽时铺在目标半区的半透明高亮块 */
  private dropPreview!: HTMLElement;
  private readonly titleText: HTMLElement;
  private readonly pinButton: HTMLElement;
  private readonly navbarButton: HTMLElement;
  private readonly targetEl?: HTMLElement;
  private readonly existingLeaf?: WorkspaceLeaf;
  private readonly onTearOut?: (
    leaf: WorkspaceLeaf,
    x: number,
    y: number,
    showNavbar: boolean,
  ) => void;
  private readonly onClose: (window: HoverWindow) => void;
  private readonly onRaise: (window: HoverWindow) => void;
  private readonly disposers: Array<() => void> = [];

  private split: WorkspaceSplit | null = null;
  private leaf: WorkspaceLeaf | null = null;
  /** 通过「拖到本窗口」并入的额外 leaf（分栏后的另一半） */
  private extraLeaves: WorkspaceLeaf[] = [];
  /** 当前正在拖拽的 leaf 来自哪个窗口；拖到另一个悬浮窗时由目标接管 */
  private static dragging: { leaf: WorkspaceLeaf; from: HoverWindow } | null = null;
  private previousActiveLeaf: WorkspaceLeaf | null = null;
  private pinned: boolean;
  private closed = false;
  private pointerInside = false;
  private closeTimer = 0;
  /** 是否显示原生文档头（返回 / 前进、面包屑与「更多」菜单） */
  private navbarVisible = false;
  /** 正在拖拽缩放时用来收尾的清理函数 */
  private resizeCleanup: (() => void) | null = null;
  private resizing = false;

  constructor(
    host: FeatureHost,
    options: HoverWindowOptions,
    onClose: (window: HoverWindow) => void,
    onRaise: (window: HoverWindow) => void,
  ) {
    this.host = host;
    this.file = options.file;
    this.linkText = options.linkText;
    this.settings = host.settings.hoverEditor;
    this.targetEl = options.targetEl;
    this.existingLeaf = options.existingLeaf;
    this.onTearOut = options.onTearOut;
    this.onClose = onClose;
    this.onRaise = onRaise;
    this.pinned = options.pinned;

    this.doc = options.targetEl?.ownerDocument ?? document;
    this.win = this.doc.defaultView ?? window;

    this.el = this.doc.createElement("div");
    this.el.className = "obplugin-hover-window";
    this.el.dataset.path = options.file.path;
    this.el.style.width = `${this.fitWidth()}px`;
    this.el.style.height = `${this.fitHeight()}px`;
    this.el.style.zIndex = String(options.zIndex);
    if (this.pinned) this.el.classList.add("is-pinned");

    const title = this.doc.createElement("div");
    title.className = "obplugin-hover-title";

    this.titleText = this.doc.createElement("div");
    this.titleText.className = "obplugin-hover-title-text";
    this.titleText.textContent = options.file.basename;
    attachTooltip(this.titleText, options.file.path);

    const actions = this.doc.createElement("div");
    actions.className = "obplugin-hover-actions";

    this.pinButton = this.createButton("pin", "钉住（不自动关闭）", () => {
      this.togglePin();
    });
    if (this.pinned) this.pinButton.classList.add("is-active");

    // 与原版一致：显示原生文档头，窗内就出现返回 / 前进、面包屑和「更多」菜单
    this.navbarButton = this.createButton("sidebar-open", "显示 / 隐藏文档头", () =>
      this.toggleViewHeader(),
    );
    actions.append(
      this.navbarButton,
      this.createButton("popup-open", "停靠到工作区（变成原生标签页）", () => this.dockToWorkspace()),
      this.createButton("x", "关闭", () => void this.close()),
    );
    // 图钉放在标题左侧，和原版一致
    title.append(this.pinButton, this.titleText, actions);
    // 从别的窗口拖出来的，延续原窗口的文档头显隐状态
    if (options.showNavbar) this.toggleViewHeader(true);

    this.body = this.doc.createElement("div");
    this.body.className = "obplugin-hover-body";
    this.bindDropTarget();

    this.el.append(title, this.body);
    this.createResizeHandles();
    this.doc.body.append(this.el);
    windowOwners.set(this.el, this);
    this.position(options);

    this.onPointerEnter = this.onPointerEnter.bind(this);
    this.onPointerLeave = this.onPointerLeave.bind(this);
    this.scheduleClose = this.scheduleClose.bind(this);
    this.onDocumentPointerDown = this.onDocumentPointerDown.bind(this);

    this.el.addEventListener("pointerenter", this.onPointerEnter);
    this.el.addEventListener("pointerleave", this.onPointerLeave);
    this.el.addEventListener("pointerdown", () => this.onRaise(this), true);
    this.disposers.push(() => {
      this.el.removeEventListener("pointerenter", this.onPointerEnter);
      this.el.removeEventListener("pointerleave", this.onPointerLeave);
    });

    // 原生文档头的「更多」按钮用 has-active-menu 做防重入：菜单关掉但 class 残留时，
    // 之后的点击会被原生处理器直接忽略，表现成「点一次有菜单，再点没反应」。
    // 这里在点击到达原生处理器前，把「菜单确实已关闭」的残留 class 清掉。
    const onHeaderClick = (event: MouseEvent): void => {
      const target = event.target as Element | null;
      const button = target?.closest<HTMLElement>(".view-header .clickable-icon");
      if (!button || !this.el.contains(button) || this.hasOpenMenu()) return;
      button.classList.remove("has-active-menu");
    };
    this.doc.addEventListener("click", onHeaderClick, true);
    this.disposers.push(() => this.doc.removeEventListener("click", onHeaderClick, true));

    const onDragStart = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest(".obplugin-hover-btn")) return;
      event.preventDefault();
      const rect = this.el.getBoundingClientRect();
      const offsetX = event.clientX - rect.left;
      const offsetY = event.clientY - rect.top;
      const move = (moveEvent: PointerEvent): void => {
        const left = Math.min(
          Math.max(moveEvent.clientX - offsetX, 16 - rect.width),
          this.win.innerWidth - 48,
        );
        const top = Math.min(
          Math.max(moveEvent.clientY - offsetY, 0),
          this.win.innerHeight - 36,
        );
        this.el.style.left = `${Math.round(left)}px`;
        this.el.style.top = `${Math.round(top)}px`;
      };
      const up = (): void => {
        title.removeEventListener("pointermove", move);
        title.removeEventListener("pointerup", up);
        title.removeEventListener("pointercancel", up);
      };
      try {
        title.setPointerCapture(event.pointerId);
      } catch {
        // 某些弹窗窗口不支持 pointer capture，退化为普通移动
      }
      title.addEventListener("pointermove", move);
      title.addEventListener("pointerup", up);
      title.addEventListener("pointercancel", up);
    };
    title.addEventListener("pointerdown", onDragStart);
  }

  get isPinned(): boolean {
    return this.pinned;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** 真正创建 leaf 并打开链接；失败时窗口自行关闭 */
  async open(): Promise<void> {
    const workspace = this.host.app.workspace;
    this.previousActiveLeaf = workspace.activeLeaf;

    const split = createDetachedSplit(workspace);
    this.split = split;
    this.body.append(splitContainerEl(split));

    // 从别的悬浮窗拖出来：直接接管已有 leaf，保留滚动位置与撤销历史
    if (this.existingLeaf) {
      this.leaf = this.existingLeaf;
      detachItem(this.existingLeaf);
      attachItem(split, 0, this.existingLeaf);
      this.titleText.textContent =
        this.existingLeaf.view?.getDisplayText?.() ?? this.file.basename;
      // 拖出成新窗时，旧手柄要留到 dragend 之后再换绑
      this.scheduleInstallDragHandle(this.existingLeaf);
      this.el.classList.add("is-ready");
      this.doc.addEventListener("pointerdown", this.onDocumentPointerDown, true);
      this.disposers.push(() =>
        this.doc.removeEventListener("pointerdown", this.onDocumentPointerDown, true),
      );
      return;
    }

    const leaf = createLeafQuietly(workspace, split);
    this.leaf = leaf;

    // 标题 / 块引用链接：把 subpath 解析成具体行，打开后直接滚到目标位置
    const link = parseLinktext(this.linkText);
    const cache = this.host.app.metadataCache.getFileCache(this.file);
    const resolved = cache && link.subpath ? resolveSubpath(cache, link.subpath) : null;
    const eState: Record<string, unknown> = {};
    if (link.subpath) eState.subpath = link.subpath;
    if (resolved) {
      eState.line = resolved.start.line;
      eState.startLoc = resolved.start;
      eState.endLoc = resolved.end ?? undefined;
    }

    await leaf.openFile(this.file, {
      active: false,
      state: { mode: this.settings.mode },
      eState,
    });
    if (this.closed) return;

    const view = leaf.view;
    this.titleText.textContent = view?.getDisplayText?.() ?? this.file.basename;
    this.installDragHandle(leaf);
    this.el.classList.add("is-ready");

    if (this.settings.autoFocus) {
      try {
        workspace.setActiveLeaf(leaf, false, false);
        if (view instanceof MarkdownView) view.editor?.focus();
      } catch (error) {
        console.warn("[obplugin] 悬浮编辑器聚焦失败", error);
      }
    }

    this.targetEl?.addEventListener("pointerleave", this.scheduleClose);
    this.disposers.push(() => this.targetEl?.removeEventListener("pointerleave", this.scheduleClose));
    this.doc.addEventListener("pointerdown", this.onDocumentPointerDown, true);
    this.disposers.push(() =>
      this.doc.removeEventListener("pointerdown", this.onDocumentPointerDown, true),
    );
  }

  togglePin(value = !this.pinned): boolean {
    this.pinned = value;
    this.el.classList.toggle("is-pinned", value);
    this.pinButton.classList.toggle("is-active", value);
    if (value) this.clearCloseTimer();
    return value;
  }

  /**
   * 显示 / 隐藏原生文档头。显示后窗内就有 Obsidian 自带的返回 / 前进、
   * 面包屑与「更多」菜单，用起来与真实文档窗口一致（原版同款 `show-navbar`）。
   */
  toggleViewHeader(value = !this.navbarVisible): boolean {
    this.navbarVisible = value;
    this.el.classList.toggle("show-navbar", value);
    this.navbarButton?.classList.toggle("is-active", value);
    return value;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearCloseTimer();
    this.resizeCleanup?.();
    for (const dispose of this.disposers.splice(0)) dispose();

    const workspace = this.host.app.workspace;
    const leaf = this.leaf;
    if (leaf && workspace.activeLeaf === leaf) {
      const previous = this.previousActiveLeaf;
      try {
        if (previous?.view) workspace.setActiveLeaf(previous, false, false);
      } catch {
        // 之前的 leaf 可能已被关闭，保持现状即可
      }
    }

    // 分栏后窗口里可能有多个 leaf，全部正常关闭（会保存内容）
    const leaves = [...(leaf ? [leaf] : []), ...this.extraLeaves];
    this.extraLeaves = [];
    for (const item of leaves) {
      try {
        item.detach();
      } catch (error) {
        console.warn("[obplugin] 关闭悬浮编辑器 leaf 失败", error);
      }
    }

    if (this.split) splitContainerEl(this.split).remove();
    this.el.remove();
    this.onClose(this);
  }

  /* ------------------------------------------------------------ 内部 */

  private fitWidth(): number {
    const available = Math.max(320, this.win.innerWidth - 16);
    return Math.min(this.settings.width, available);
  }

  private fitHeight(): number {
    const available = Math.max(220, this.win.innerHeight - 16);
    return Math.min(this.settings.height, available);
  }

  private position(options: HoverWindowOptions): void {
    const rect = options.targetEl?.getBoundingClientRect();
    const width = this.el.offsetWidth || this.settings.width;
    const height = this.el.offsetHeight || this.settings.height;
    const anchor: HoverRect = options.anchor ??
      (rect
        ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
        : {
            left: this.win.innerWidth / 2 - 40,
            right: this.win.innerWidth / 2 + 40,
            top: this.win.innerHeight / 2 - 40,
            bottom: this.win.innerHeight / 2 + 40,
          });
    const placement = placeHoverWindow({
      target: anchor,
      size: { width, height },
      viewport: { width: this.win.innerWidth, height: this.win.innerHeight },
      index: options.index,
    });
    this.el.style.left = `${placement.left}px`;
    this.el.style.top = `${placement.top}px`;
  }

  /**
   * 八个方向的缩放手柄。CSS 的 `resize: both` 只能拖右下角，且在 Obsidian 里
   * 常被窗格样式盖掉，所以这里自己画四边 + 四角，全部用 pointer 事件驱动。
   */
  private createResizeHandles(): void {
    const directions = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
    for (const direction of directions) {
      const handle = this.doc.createElement("div");
      handle.className = `obplugin-hover-resize is-${direction}`;
      handle.addEventListener("pointerdown", (event) => this.startResize(event, direction));
      this.el.append(handle);
    }
  }

  private startResize(event: PointerEvent, direction: string): void {
    if (event.button !== 0 || this.closed) return;
    event.preventDefault();
    event.stopPropagation();
    this.clearCloseTimer();
    this.resizeCleanup?.();

    const rect = this.el.getBoundingClientRect();
    const start = {
      x: event.clientX,
      y: event.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
    const minWidth = 320;
    const minHeight = 220;
    const maxWidth = Math.max(minWidth, this.win.innerWidth - 16);
    const maxHeight = Math.max(minHeight, this.win.innerHeight - 16);
    const clamp = (value: number, min: number, max: number): number =>
      Math.min(Math.max(value, min), max);

    const move = (moveEvent: PointerEvent): void => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      let { left, top, width, height } = start;

      if (direction.includes("e")) {
        width = clamp(start.width + dx, minWidth, Math.min(maxWidth, this.win.innerWidth - 8 - left));
      }
      if (direction.includes("s")) {
        height = clamp(
          start.height + dy,
          minHeight,
          Math.min(maxHeight, this.win.innerHeight - 8 - top),
        );
      }
      if (direction.includes("w")) {
        // 右边固定，左边跟着走：先算宽度上限，再反推 left
        width = clamp(start.width - dx, minWidth, Math.min(maxWidth, start.left + start.width - 8));
        left = start.left + start.width - width;
      }
      if (direction.includes("n")) {
        height = clamp(
          start.height - dy,
          minHeight,
          Math.min(maxHeight, start.top + start.height - 8),
        );
        top = start.top + start.height - height;
      }

      this.el.style.width = `${Math.round(width)}px`;
      this.el.style.height = `${Math.round(height)}px`;
      this.el.style.left = `${Math.round(left)}px`;
      this.el.style.top = `${Math.round(top)}px`;
    };

    const finish = (): void => {
      this.doc.removeEventListener("pointermove", move, true);
      this.doc.removeEventListener("pointerup", finish, true);
      this.doc.removeEventListener("pointercancel", finish, true);
      this.el.classList.remove("is-resizing");
      this.resizing = false;
      this.resizeCleanup = null;
      // 拖到窗口外侧松手时，仍按正常的「指针已离开」规则收尾
      if (!this.pointerInside) this.scheduleClose();
    };

    this.resizeCleanup = finish;
    this.resizing = true;
    this.el.classList.add("is-resizing");
    this.doc.addEventListener("pointermove", move, true);
    this.doc.addEventListener("pointerup", finish, true);
    this.doc.addEventListener("pointercancel", finish, true);
  }

  /**
   * 接受从**另一个悬浮窗**拖来的 leaf：预览细分到指针下那一栏的上下左右，
   * 松手只拆那一栏，因此双栏 / 四宫格等组合都能继续叠。
   */
  private bindDropTarget(): void {
    // 半透明色块：模拟 Obsidian 原生分栏预览，只在目标悬浮窗内部出现
    this.dropPreview = this.doc.createElement("div");
    this.dropPreview.className = "obplugin-hover-drop-preview";
    this.body.append(this.dropPreview);

    const over = (event: DragEvent): void => {
      const drag = HoverWindow.dragging;
      if (!drag || this.closed) return;
      const target = this.leafAt(event.target);
      // 拖到自己身上不算目标；同窗口内换位置也允许
      if (!target || target === drag.leaf) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      this.showDropPreview(target, this.dropZoneOf(event, target));
    };
    const leave = (event: DragEvent): void => {
      const related = event.relatedTarget as Node | null;
      if (related && this.body.contains(related)) return;
      this.hideDropPreview();
    };
    const drop = (event: DragEvent): void => {
      const drag = HoverWindow.dragging;
      if (!drag || this.closed) return;
      const target = this.leafAt(event.target);
      if (!target || target === drag.leaf) return;
      event.preventDefault();
      event.stopPropagation();
      const zone = this.dropZoneOf(event, target);
      this.hideDropPreview();
      const from = drag.from;
      this.adoptLeaf(drag.leaf, target, zone);
      // 同一窗口内换位置：没有来源窗口需要收尾
      if (from === this) HoverWindow.dragging = null;
      else from.scheduleDragFinish(drag.leaf);
    };
    // 拖到所有悬浮窗之外：按原生方式停靠回主区域（主界面不会出现预览阴影）
    const documentOver = (event: DragEvent): void => {
      const drag = HoverWindow.dragging;
      if (!drag || drag.from !== this || this.closed) return;
      const target = event.target as Element | null;
      if (target?.closest(".obplugin-hover-window")) return;
      // 必须 preventDefault，浏览器才会允许在悬浮窗外松手并派发 drop
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    };
    const documentDrop = (event: DragEvent): void => {
      const drag = HoverWindow.dragging;
      if (!drag || drag.from !== this || this.closed) return;
      const target = event.target as Element | null;
      if (target?.closest(".obplugin-hover-window")) return;
      event.preventDefault();
      this.onTearOut?.(drag.leaf, event.clientX, event.clientY, this.navbarVisible);
      this.scheduleDragFinish(drag.leaf);
    };

    // dragend 挂在文档上：手柄可能刚换绑/被移走，靠源元素自己派发不可靠
    const documentDragEnd = (): void => {
      const drag = HoverWindow.dragging;
      if (!drag || drag.from !== this) return;
      this.finishDrag(drag.leaf);
    };

    // 捕获阶段拦下，避免被 CodeMirror 当成拖入文本处理
    this.el.addEventListener("dragover", over, true);
    this.el.addEventListener("dragleave", leave, true);
    this.el.addEventListener("drop", drop, true);
    this.doc.addEventListener("dragover", documentOver, true);
    this.doc.addEventListener("drop", documentDrop, true);
    this.doc.addEventListener("dragend", documentDragEnd, true);
    this.disposers.push(() => {
      this.el.removeEventListener("dragover", over, true);
      this.el.removeEventListener("dragleave", leave, true);
      this.el.removeEventListener("drop", drop, true);
      this.doc.removeEventListener("dragover", documentOver, true);
      this.doc.removeEventListener("drop", documentDrop, true);
      this.doc.removeEventListener("dragend", documentDragEnd, true);
    });
  }

  /** 指针落在窗口内哪一栏（leaf）上 */
  private leafAt(target: EventTarget | null): WorkspaceLeaf | null {
    const element = target as Element | null;
    if (!element) return null;
    const leaves = [...(this.leaf ? [this.leaf] : []), ...this.extraLeaves];
    for (const leaf of leaves) {
      if (leaf.view.containerEl.contains(element)) return leaf;
    }
    return null;
  }

  /** 按目标栏的矩形把预览块铺在即将分出的那一半上 */
  private showDropPreview(leaf: WorkspaceLeaf, zone: string): void {
    const bodyRect = this.body.getBoundingClientRect();
    const rect = leaf.view.containerEl.getBoundingClientRect();
    const pad = 6;
    const gap = 4;
    const halfWidth = (rect.width - pad * 2 - gap) / 2;
    const halfHeight = (rect.height - pad * 2 - gap) / 2;
    let left = rect.left - bodyRect.left + pad;
    let top = rect.top - bodyRect.top + pad;
    let width = rect.width - pad * 2;
    let height = rect.height - pad * 2;

    if (zone === "left" || zone === "right") {
      width = halfWidth;
      if (zone === "right") left += halfWidth + gap;
    } else {
      height = halfHeight;
      if (zone === "bottom") top += halfHeight + gap;
    }

    Object.assign(this.dropPreview.style, {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
      width: `${Math.round(width)}px`,
      height: `${Math.round(height)}px`,
    });
    this.dropPreview.classList.add("is-visible");
  }

  private hideDropPreview(): void {
    this.dropPreview.classList.remove("is-visible");
  }

  private dropZoneOf(
    event: DragEvent,
    leaf: WorkspaceLeaf,
  ): "left" | "right" | "top" | "bottom" {
    const rect = leaf.view.containerEl.getBoundingClientRect();
    const x = (event.clientX - rect.left) / Math.max(1, rect.width);
    const y = (event.clientY - rect.top) / Math.max(1, rect.height);
    if (Math.abs(x - 0.5) > Math.abs(y - 0.5)) return x < 0.5 ? "left" : "right";
    return y < 0.5 ? "top" : "bottom";
  }

  /** 只拆指针下那一栏：目标 leaf 换成一层新的 split，实现任意嵌套组合 */
  private adoptLeaf(dragged: WorkspaceLeaf, target: WorkspaceLeaf, zone: string): void {
    if (!this.split || dragged === target) return;
    const parent = leafParentOf(target) as WorkspaceSplit | null;
    if (!parent) return;
    const sameWindow = this.isLeafInside(dragged);
    const sideBySide = zone === "left" || zone === "right";
    // Obsidian 的命名方向：vertical = 左右（flex-row），horizontal = 上下
    const nested = createDetachedSplit(
      this.host.app.workspace,
      sideBySide ? "vertical" : "horizontal",
    );
    const draggedFirst = zone === "left" || zone === "top";

    detachItem(dragged);
    // 摘掉 dragged 可能让它原来的嵌套 split 被整层移除，target 在父级里的下标会跟着变，
    // 所以必须重新取一次；再原位替换，避免 target 是最后一个子项时整层 split 被删。
    const index = (parent as unknown as { children?: unknown[] }).children?.indexOf(target);
    replaceItem(parent, typeof index === "number" && index >= 0 ? index : 0, target, nested);
    attachItem(nested, 0, draggedFirst ? dragged : target);
    attachItem(nested, 1, draggedFirst ? target : dragged);

    if (sameWindow) return;

    if (!this.extraLeaves.includes(dragged)) this.extraLeaves.push(dragged);
    // drop 阶段不要动拖拽源手柄，等 dragend 结束后再换绑
    this.scheduleInstallDragHandle(dragged);
    // 结构万一没接上，至少不要把空壳留在屏幕上
    this.win.setTimeout(() => this.pruneIfEmpty(), 0);
  }

  /** leaf 的内容 DOM 是否还挂在本窗口的游离 split 下 */
  private isLeafInside(leaf: WorkspaceLeaf): boolean {
    return !!this.split && splitContainerEl(this.split).contains(leaf.view.containerEl);
  }

  /**
   * 给原生 view-header 补一个可拖拽图标：Obsidian 1.6 起去掉了这个图标，
   * 原版 Hover Editor 也是补回它，才能把悬浮窗里的 leaf 拖进主区域分屏 / 停靠。
   *
   * 手柄元素**不能删除重建**：它可能正是当前拖拽的源元素，删掉会让 dragend 不再派发，
   * 来源窗口就永远收不掉（表现为拖走后留下一个空窗）。这里只替换事件绑定。
   */
  private installDragHandle(leaf: WorkspaceLeaf): void {
    if (this.closed) return;
    const header = leaf.view.containerEl.querySelector<HTMLElement>(".view-header");
    if (!header) return;

    let handle = header.querySelector<HTMLElement>(".obplugin-hover-drag");
    if (!handle) {
      handle = this.doc.createElement("div");
      handle.className = "clickable-icon view-header-icon obplugin-hover-drag";
      handle.draggable = true;
      header.prepend(handle);
    }
    const previous = dragHandleHandlers.get(handle);
    if (previous) handle.removeEventListener("dragstart", previous.start);

    const view = leaf.view as unknown as { getIcon?: () => string; getDisplayText?: () => string };
    setIcon(handle, view.getIcon?.() ?? "file");
    attachTooltip(handle, "拖到另一个悬浮窗的边缘拆分停靠，拖出窗口会拆成新的悬浮窗");
    const start = (event: DragEvent): void => {
      // 按 leaf 当前所在的 DOM 反查归属窗口：手柄可能刚随分栏换了宿主
      const owner = ownerWindowOf(leaf) ?? this;
      HoverWindow.dragging = { leaf, from: owner };
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        // 只写自定义类型：Obsidian 不会把它当标签拖拽，CodeMirror 也不会插入文本
        event.dataTransfer.setData(
          "application/x-obplugin-hover-leaf",
          view.getDisplayText?.() ?? "hover-editor",
        );
      }
      // 不调用 workspace.onDragLeaf：那会让主界面画出分栏预览阴影
      event.stopPropagation();
    };
    handle.addEventListener("dragstart", start);
    dragHandleHandlers.set(handle, { start });
  }

  /** 拖拽结束之后再换绑手柄：drop 阶段就改绑会把 dragend 交给新窗口，原窗口收不掉 */
  private scheduleInstallDragHandle(leaf: WorkspaceLeaf): void {
    this.win.setTimeout(() => this.installDragHandle(leaf), 0);
  }

  /** 拖拽收尾：按 DOM 实况校正跟踪表，必要时关窗 / 晋升剩余栏（可重复调用） */
  private finishDrag(leaf: WorkspaceLeaf): void {
    if (HoverWindow.dragging?.leaf === leaf) HoverWindow.dragging = null;
    if (this.closed || !this.split) return;

    // 跟踪表可能因为多次并栏 / 拖出而过期，先按「DOM 还在不在本窗口」筛一遍
    this.extraLeaves = this.extraLeaves.filter((item) => this.isLeafInside(item));
    if (!this.isLeafInside(leaf) && leaf === this.leaf) {
      const next = this.extraLeaves.shift();
      if (!next) {
        this.leaf = null;
        this.disposeChrome(this.split);
        return;
      }
      this.leaf = next;
      const text = next.view.getDisplayText?.() ?? "";
      this.titleText.textContent = text;
      attachTooltip(this.titleText, text);
    }

    this.pruneIfEmpty();
  }

  /**
   * 兜底：窗口 split 里已经没有任何 leaf DOM 时只拆外壳，避免残留空窗。
   * 正常情况下不会走到这里；一旦触发说明某次搬 leaf 失败，至少别把空壳留在屏幕上。
   */
  pruneIfEmpty(): void {
    if (this.closed || !this.split) return;
    if (splitContainerEl(this.split).querySelector(".workspace-leaf")) return;
    console.warn("[obplugin] 悬浮编辑器：窗口内已无内容，关闭空窗");
    this.leaf = null;
    this.extraLeaves = [];
    this.disposeChrome(this.split);
  }

  /**
   * drop 之后延迟兜底收尾：Chromium 在拖拽源 DOM 被移动 / 换绑后可能不再派发 dragend，
   * 只靠 dragend 会留下收不掉的空窗口。
   */
  private scheduleDragFinish(leaf: WorkspaceLeaf): void {
    this.win.setTimeout(() => this.finishDrag(leaf), 0);
  }

  /** 拆掉窗口与游离 split；leaf 已交给工作区时不要 detach */
  private disposeChrome(split: WorkspaceSplit): void {
    this.leaf = null;
    this.split = null;
    this.closed = true;
    this.clearCloseTimer();
    this.resizeCleanup?.();
    for (const dispose of this.disposers.splice(0)) dispose();
    splitContainerEl(split).remove();
    this.el.remove();
    windowOwners.delete(this.el);
    this.onClose(this);
  }

  private createButton(icon: string, label: string, onClick: () => void): HTMLElement {
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = "obplugin-hover-btn";
    setIcon(button, icon);
    // 无障碍名称用隐藏文本，不用 aria-label（否则 Obsidian 会再叠一层原生提示）
    const sr = this.doc.createElement("span");
    sr.className = "obplugin-sr-only";
    sr.textContent = label;
    button.append(sr);
    attachTooltip(button, label);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private onPointerEnter(): void {
    this.pointerInside = true;
    this.clearCloseTimer();
  }

  private onPointerLeave(): void {
    this.pointerInside = false;
    this.scheduleClose();
  }

  /**
   * 原生菜单（文档头「更多」、右键菜单等）挂在 body 上，属于窗口外部。
   * 菜单打开期间不能按「点击外部就关窗」处理，否则点菜单项的 pointerdown
   * 会先把 leaf detach 掉，菜单项看起来就像点了没反应。
   */
  private hasOpenMenu(): boolean {
    return !!this.doc.body.querySelector(".menu, .menu-container");
  }

  private onDocumentPointerDown(event: PointerEvent): void {
    if (this.closed || this.pinned) return;
    const target = event.target as Node | null;
    if (target && this.el.contains(target)) return;
    if (target instanceof Element && target.closest(".menu, .menu-container")) return;
    if (this.hasOpenMenu()) return;
    void this.close();
  }

  private scheduleClose(): void {
    // 拖拽过程中不要把任何悬浮窗自动关掉，否则拖到一半目标窗就没了
    if (this.closed || this.pinned || this.resizing || HoverWindow.dragging || this.hasOpenMenu()) {
      return;
    }
    if (this.el.contains(this.doc.activeElement)) return;
    this.clearCloseTimer();
    this.closeTimer = this.win.setTimeout(() => {
      if (!this.pointerInside && !this.pinned && !HoverWindow.dragging && !this.hasOpenMenu()) {
        void this.close();
      }
    }, this.settings.closeDelay);
  }

  private clearCloseTimer(): void {
    if (!this.closeTimer) return;
    this.win.clearTimeout(this.closeTimer);
    this.closeTimer = 0;
  }

  /**
   * 停靠回工作区：把窗内的真实 leaf 直接挪进第一个标签组，窗口随之消失。
   * 与原版 `dockPopoverToWorkspace` 相同——不新建 leaf、不重新打开文件，
   * 因此滚动位置、撤销历史与未保存的编辑都原样保留。
   */
  dockToWorkspace(): void {
    if (this.closed) return;
    const leaf = this.leaf;
    const split = this.split;
    if (!leaf || !split) return;

    if (!dockLeafToWorkspace(this.host.app.workspace, leaf, split)) {
      console.warn("[obplugin] 悬浮编辑器：没有可停靠的标签组");
      return;
    }
    // 分栏产生的另一半也一起停靠成标签页，避免留下孤儿视图
    for (const extra of this.extraLeaves) {
      dockLeafToWorkspace(this.host.app.workspace, extra);
    }
    this.extraLeaves = [];

    this.disposeChrome(split);
  }
}
