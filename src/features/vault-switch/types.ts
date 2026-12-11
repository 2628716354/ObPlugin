/**
 * 仓库切换功能用到的 Electron / Obsidian 内部接口类型。
 *
 * 这些都是 undocumented internals，用最小接口描述，仅覆盖我们真正调用到的成员。
 * 定义在独立文件里，方便 core.ts 写纯逻辑并用 mock 单测，不依赖真实 Electron。
 */

/** 窗口矩形 */
export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 当前窗口的几何快照：位置尺寸 + 最大化/全屏状态 */
export interface Geometry {
  maximized: boolean;
  fullscreen: boolean;
  /** 还原态矩形：最大化/全屏时也有效，用于套给目标窗口 */
  rect: WindowRect;
  /** 实际显示矩形（getBounds）。只用于判断「两个窗口看起来是否一致」，可比可缺 */
  view?: WindowRect;
}

/** 一个 Electron BrowserWindow 的最小接口 */
export interface BrowserWindowLike {
  id: number;
  webContents: { id: number };
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  getBounds(): WindowRect;
  /** 最大化/全屏时的「还原态」矩形，接管时用它而不是被放大的 bounds */
  getNormalBounds(): WindowRect;
  setBounds(rect: WindowRect): void;
  maximize(): void;
  unmaximize(): void;
  setFullScreen(flag: boolean): void;
  show(): void;
  hide(): void;
  focus(): void;
  /** 判断是否为根窗口（无父窗口、无 opener），排除弹窗/子窗口 */
  getParentWindow(): BrowserWindowLike | null;
  /** 最小化状态与还原（老版本可能没有，调用前要判存在） */
  isMinimized?(): boolean;
  restore?(): void;
  /** 关闭窗口（连带关闭用） */
  close?(): void;
}

/** ipcRenderer 的最小接口 */
export interface IpcRendererLike {
  sendSync(channel: string, ...args: unknown[]): unknown;
}

/** @electron/remote 的最小接口 */
export interface RemoteLike {
  getCurrentWindow(): BrowserWindowLike;
  getFocusedWindow(): BrowserWindowLike | null;
  BrowserWindow: {
    getAllWindows(): BrowserWindowLike[];
    fromId(id: number): BrowserWindowLike | null;
  };
  /** 主进程 app.getPath("userData")，用于定位 obsidian.json（尽力而为） */
  app?: { getPath(name: string): string };
}

/** Obsidian 暴露在 window 上的 electron 对象 */
export interface ElectronBridge {
  ipcRenderer?: IpcRendererLike;
  remote?: RemoteLike;
}

/** Obsidian 注册表里的仓库条目 */
export interface VaultEntry {
  id: string;
  path: string;
  ts?: number;
  open?: boolean;
}

export type VaultList = Record<string, VaultEntry>;
