/**
 * 功能级生命周期作用域：功能挂的每一个监听、定时器都在这里登记，停用功能或卸载插件时统一回收。
 *
 * 为什么要有它：Obsidian 只自动回收经 `registerEvent` / `registerDomEvent` / `registerInterval`
 * 登记的东西，功能里直接写 `workspace.on(...)`、`document.addEventListener(...)` 留下的监听
 * 会跨重载存活，下次加载再挂一遍 —— 右键菜单叠出多条重复项就是这么来的。
 * 现在统一走 scope，功能作者不需要记得在 dispose 里逐个 `off`。
 */
import type {
  Editor,
  EventRef,
  MarkdownFileInfo,
  MarkdownView,
  Menu,
  TAbstractFile,
  TFile,
  Workspace,
  WorkspaceLeaf,
  WorkspaceWindow,
} from "obsidian";

/**
 * 工作区事件名 → 回调签名。
 * Obsidian 的 `Workspace.on` 是一堆重载，取不出统一的函数签名，这里显式列举项目实际用到的事件；
 * 需要新事件时在类型和 `WorkspaceEvents` 里各加一行即可。
 */
export interface WorkspaceEventCallbacks {
  "file-menu": (menu: Menu, file: TAbstractFile, source: string, leaf?: WorkspaceLeaf) => unknown;
  /** 打开文件后；关闭 / 切换标签时不带参数或带 null */
  "file-open": (file: TFile | null) => unknown;
  /** 活动窗格切换（含 pane 获得焦点）；关闭时为 null */
  "active-leaf-change": (leaf: WorkspaceLeaf | null) => unknown;
  /** 编辑器右键菜单（阅读视图走 `file-menu` 或文档内悬浮条） */
  "editor-menu": (
    menu: Menu,
    editor: Editor,
    info: MarkdownView | MarkdownFileInfo,
  ) => unknown;
  /** 布局变化：分屏、切换视图、切换阅读 / 编辑模式都会触发 */
  "layout-change": () => unknown;
  /** 打开弹窗（popout）窗口 */
  "window-open": (win: WorkspaceWindow, window: Window) => unknown;
  "css-change": (data?: { source?: string }) => unknown;
  /** 宿主内部事件（样式设置重新解析），没有公开类型 */
  "parse-style-settings": () => unknown;
  /**
   * 宿主内部事件：链接悬停。Obsidian 的 `trigger("hover-link", 信息)` 只传一个对象
   * （编辑器 / 文件列表 / 搜索结果等来源都走它），Page Preview 核心插件正常消费；
   * 悬浮编辑器在 Page Preview 被禁用时自行监听。
   */
  "hover-link": (info: {
    event?: MouseEvent;
    source?: string;
    hoverParent?: unknown;
    targetEl: HTMLElement;
    linktext: string;
    sourcePath?: string;
    state?: unknown;
  }) => unknown;
}

export interface HostScope {
  /** 作用域是否已释放；释放后再登记会立即清理，不会泄漏 */
  readonly disposed: boolean;
  /** 工作区事件：`file-menu`、`css-change` 等 */
  onWorkspace<K extends keyof WorkspaceEventCallbacks>(
    event: K,
    callback: WorkspaceEventCallbacks[K],
  ): void;
  /** 全局 DOM 监听：`document` / `window` 上的 pointerdown、keydown、paste 等 */
  onDom<T extends Event = Event>(
    target: EventTarget,
    type: string,
    callback: (event: T) => void,
    options?: AddEventListenerOptions | boolean,
  ): void;
  /** 定时器（毫秒）；scope 释放时自动 clearInterval */
  interval(ms: number, callback: () => void): void;
  /** 任意清理动作（例如挂到某个外部对象上的补丁还原） */
  cleanup(dispose: () => void): void;
  /** 释放：按登记顺序的逆序执行清理，可重复调用 */
  dispose(): void;
}

export class FeatureScope implements HostScope {
  private readonly disposers: Array<() => void> = [];
  private closed = false;

  constructor(private readonly workspace: Workspace) {}

  get disposed(): boolean {
    return this.closed;
  }

  onWorkspace<K extends keyof WorkspaceEventCallbacks>(
    event: K,
    callback: WorkspaceEventCallbacks[K],
  ): void {
    const ref: EventRef = this.workspace.on(event as never, callback as never);
    this.cleanup(() => this.workspace.offref(ref));
  }

  onDom<T extends Event = Event>(
    target: EventTarget,
    type: string,
    callback: (event: T) => void,
    options?: AddEventListenerOptions | boolean,
  ): void {
    const listener = callback as EventListener;
    target.addEventListener(type, listener, options);
    this.cleanup(() => target.removeEventListener(type, listener, options));
  }

  interval(ms: number, callback: () => void): void {
    const id = window.setInterval(callback, ms);
    this.cleanup(() => window.clearInterval(id));
  }

  cleanup(dispose: () => void): void {
    // 作用域已释放：后来的登记直接清掉，避免释放之后又挂上一个永远没人撤的监听
    if (this.closed) {
      dispose();
      return;
    }
    this.disposers.push(dispose);
  }

  dispose(): void {
    this.closed = true;
    // 逆序撤销：后挂的监听可能依赖先挂的资源
    for (const dispose of this.disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch (error) {
        console.warn("[obplugin] 释放监听失败", error);
      }
    }
  }
}
