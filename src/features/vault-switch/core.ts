/**
 * 仓库切换纯逻辑：不碰真实 Electron / Obsidian，全部可单测。
 *
 * 「隐藏/唤回」方案的语义：
 *  - 目标仓库的窗口搬到当前窗口的位置并显示（show + focus）；
 *  - 当前仓库的窗口只 hide()，不关闭，笔记状态原样保留；
 *  - 切回时反过来，因此每个参与切换的仓库都要启用本功能。
 *
 * 这里只负责「判定」与「生成几何动作」，实际调用 Electron API 在 controller.ts。
 */
import type {
  BrowserWindowLike,
  Geometry,
  VaultEntry,
  VaultList,
  WindowRect,
} from "./types";

/** 路径归一化：去掉首尾斜杠、反斜杠转正斜杠、小写，便于跨平台比较 */
export function normalizeVaultPath(input: string): string {
  return input.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
}

/** 判断注册表条目是否就是目标路径 */
export function entryMatchesPath(entry: VaultEntry, target: string): boolean {
  return normalizeVaultPath(entry.path ?? "") === normalizeVaultPath(target);
}

/** 从 Obsidian vault 注册表里按路径找仓库 id */
export function findVaultId(list: VaultList, target: string): string | null {
  for (const [id, entry] of Object.entries(list)) {
    if (entry && entryMatchesPath(entry, target)) return id;
  }
  return null;
}

/** 是否为根窗口：排除已销毁、带父窗口、带 opener 的子窗口/弹窗 */
export function isRootWindow(win: BrowserWindowLike, excludeWebContentsId?: number): boolean {
  if (win.isDestroyed()) return false;
  if (typeof excludeWebContentsId === "number" && win.webContents?.id === excludeWebContentsId) {
    return false;
  }
  try {
    if (win.getParentWindow()) return false;
  } catch {
    /* 老版本没有 getParentWindow 时视为根窗口 */
  }
  return true;
}

/**
 * 窗口 → 仓库 的登记表，内容由各窗口的 `hello` 消息填充。
 *
 * 这是隐藏窗口能被找回的关键：隐藏后原生 `vault-open` 只会 focus 它，
 * 而隐藏窗口收到 focus 不会显示，表现就是「点了切换一动不动」（v1.40.29~32 的现场）。
 * 有了登记表就能直接问「谁是 D:\Notes\Wiki 的窗口」。
 */
export interface RegistryEntry {
  windowId: number;
  path: string;
  ts: number;
}

export class VaultWindowRegistry {
  private readonly entries = new Map<number, RegistryEntry>();

  /** 记录/更新一个窗口显示的仓库（路径归一化后存） */
  record(windowId: number, path: string, ts: number = Date.now()): void {
    this.entries.set(windowId, { windowId, path: normalizeVaultPath(path), ts });
  }

  forget(windowId: number): void {
    this.entries.delete(windowId);
  }

  list(): RegistryEntry[] {
    return [...this.entries.values()];
  }

  size(): number {
    return this.entries.size;
  }

  /**
   * 按仓库路径找窗口 id，排除自己与已销毁窗口。
   * isAlive 由调用方注入（真实实现用 BrowserWindow.fromId 校验），单测可直接省。
   */
  find(
    path: string,
    excludeWindowId: number,
    isAlive?: (windowId: number) => boolean,
  ): RegistryEntry | null {
    const target = normalizeVaultPath(path);
    if (!target) return null;
    for (const entry of this.entries.values()) {
      if (entry.windowId === excludeWindowId) continue;
      if (entry.path !== target) continue;
      if (!isAlive || isAlive(entry.windowId)) return entry;
    }
    return null;
  }
}

/**
 * 所有「隐藏着的根窗口」的 id，排除自己。
 * 这是登记表之外的兜底：目标仓库若只有一个窗口在后台，它就是唯一候选。
 */
export function hiddenRootWindowIds(
  windows: readonly BrowserWindowLike[],
  excludeId: number,
): number[] {
  const ids: number[] = [];
  for (const win of windows) {
    if (win.id === excludeId) continue;
    if (!isRootWindow(win)) continue;
    try {
      if (!win.isVisible()) ids.push(win.id);
    } catch {
      /* 读不到可见性就当它不是候选 */
    }
  }
  return ids;
}

/**
 * 把窗口显示到前台：show →（最小化时）restore → focus。
 * 全屏窗口不 focus，避免打断全屏过渡，与接管逻辑保持一致。
 */
export function bringToFront(win: BrowserWindowLike): void {
  try {
    win.show();
  } catch {
    /* 尽力而为 */
  }
  try {
    if (win.isMinimized?.()) win.restore?.();
  } catch {
    /* 老版本无 restore */
  }
  try {
    if (!win.isFullScreen()) win.focus();
  } catch {
    /* 尽力而为 */
  }
}

/**
 * 采集当前窗口几何。
 *  - `rect`：还原态矩形（最大化/全屏时取 `getNormalBounds()`），套给目标窗口用；
 *  - `view`：此刻屏幕上实际占的矩形（`getBounds()`），只用来判断「两个窗口看起来是不是一样」。
 *    两条都要留：两个窗口都最大化时还原态矩形往往不同（各自记着自己的还原尺寸），
 *    但屏幕上的观感完全一样，只比 `rect` 会误判成「需要搬动」。
 */
export function captureGeometry(win: BrowserWindowLike): Geometry {
  const maximized = win.isMaximized();
  const fullscreen = win.isFullScreen();
  let view: WindowRect;
  let rect: WindowRect;
  try {
    view = win.getBounds();
  } catch {
    view = { x: 0, y: 0, width: 0, height: 0 };
  }
  try {
    rect = maximized || fullscreen ? win.getNormalBounds() : win.getBounds();
  } catch {
    rect = view;
  }
  return { maximized, fullscreen, rect: { ...rect }, view: { ...view } };
}

/**
 * 生成把目标窗口接管为当前几何的动作序列。
 *
 * 顺序很关键：全屏要最后设置（设置全屏会覆盖 bounds），最大化要在 bounds 之后。
 * 当前窗口是最大化/全屏时，先按「还原态」摆好位置，再恢复最大化/全屏，
 * 这样切回普通态时窗口尺寸仍然正确。
 */
export interface GeometryAction {
  kind: "setBounds" | "maximize" | "unmaximize" | "setFullScreen";
  rect?: WindowRect;
  flag?: boolean;
}

/** 矩形是否实质相同（差 2px 内算相同，避免 DPI 取整导致无意义搬动） */
export function rectsEqual(a: WindowRect, b: WindowRect, tolerance = 2): boolean {
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  );
}

/**
 * 只生成**必要**的几何动作；目标窗口的观感已经一致时返回空数组。
 *
 * 这里是「切换时闪烁抖动」的修复（v1.40.36）：旧实现无条件走
 * `unmaximize → setFullScreen(false) → setBounds → maximize`，即使两个窗口都最大化、
 * 位置一模一样也照走一遍。Electron 这几个调用在主进程是**异步**的，`show()` 往往在
 * 它们生效之前就返回，于是窗口先按旧尺寸闪一下、再被缩放/移动到位 —— 用户看到的就是抖动。
 * 两个窗口都最大化（最常见场景）时现在什么都不做，直接 show，视觉上是一次干净的切换。
 */
export function planGeometry(current: Geometry, target: Geometry): GeometryAction[] {
  const currentView = current.view ?? current.rect;
  const targetView = target.view ?? target.rect;
  const sameState =
    current.maximized === target.maximized && current.fullscreen === target.fullscreen;
  if (sameState && rectsEqual(currentView, targetView)) return [];

  const actions: GeometryAction[] = [];
  // 先归一化目标窗口自身的状态，否则 setBounds 对最大化/全屏窗口不生效
  if (current.maximized) actions.push({ kind: "unmaximize" });
  if (current.fullscreen) actions.push({ kind: "setFullScreen", flag: false });
  if (!rectsEqual(current.rect, target.rect)) {
    actions.push({ kind: "setBounds", rect: { ...target.rect } });
  }
  if (target.maximized) actions.push({ kind: "maximize" });
  else if (target.fullscreen) actions.push({ kind: "setFullScreen", flag: true });
  return actions;
}

/** 执行几何动作；每一步单独 try，某步失败不影响后续步骤 */
export function applyGeometry(win: BrowserWindowLike, actions: readonly GeometryAction[]): void {
  for (const action of actions) {
    try {
      switch (action.kind) {
        case "setBounds":
          if (action.rect) win.setBounds(action.rect);
          break;
        case "maximize":
          win.maximize();
          break;
        case "unmaximize":
          if (win.isMaximized()) win.unmaximize();
          break;
        case "setFullScreen":
          win.setFullScreen(action.flag === true);
          break;
      }
    } catch {
      /* 接管是尽力而为：某步失败也要继续尝试后面的动作 */
    }
  }
}

/**
 * 是否至少有一个可见的根窗口。
 * 隐藏当前窗口前/后都要用它兜底：绝不能出现「所有窗口都不可见」的状态。
 */
export function hasVisibleRootWindow(
  windows: readonly BrowserWindowLike[],
  destroyedIds: ReadonlySet<number> = new Set(),
): boolean {
  return windows.some((win) => {
    if (destroyedIds.has(win.id)) return false;
    try {
      if (win.isDestroyed()) return false;
      if (!isRootWindow(win)) return false;
      return win.isVisible();
    } catch {
      return false;
    }
  });
}

/** 等待窗口显示完成的最大时间，超时说明窗口可能永远不显示，降级处理 */
export const SHOW_WAIT_TIMEOUT_MS = 8000;
/** 等待轮询间隔 */
export const SHOW_POLL_INTERVAL_MS = 25;

/**
 * 把「当前仓库」挪到仓库列表最后，其它仓库保持原有相对顺序。
 *
 * 为什么要在意顺序：Obsidian 自带的仓库切换弹窗把**当前仓库**（带「使用中」徽标）
 * 排在首项，只有两个仓库时每次都得往下挪一格才能选到目标，一天切十次就是十次多余操作。
 * 它读的正是 `vault-list` IPC，我们已经在 patch sendSync，顺手把顺序改成「目标在前」。
 *
 * 同时把当前仓库的 `ts` 降到 0：有些版本按 `ts`（上次打开时间）倒序渲染，
 * 光调 key 顺序不生效。只改返回给渲染层的副本，不动 obsidian.json 里的真实记录。
 */
export function moveVaultLast(list: VaultList, selfPath: string): VaultList {
  const target = normalizeVaultPath(selfPath);
  const entries = Object.entries(list ?? {});
  if (!target || entries.length < 2) return list;

  const isSelf = (entry: VaultEntry | undefined): boolean =>
    !!entry && normalizeVaultPath(entry.path ?? "") === target;
  const others = entries.filter(([, entry]) => !isSelf(entry));
  const self = entries.filter(([, entry]) => isSelf(entry));
  if (!self.length) return list;

  const out: VaultList = {};
  for (const [id, entry] of [...others, ...self]) {
    out[id] = isSelf(entry) ? { ...entry, ts: 0 } : entry;
  }
  return out;
}

/**
 * 仓库选择弹窗的排序：上次切换过的目标排首项，其次「已有窗口在后台」的（能原地秒切），
 * 最后是不在后台的（要新开窗口）。Array.prototype.sort 是稳定排序，同分组保持原顺序。
 */
export function orderVaultsForPicker(
  entries: readonly VaultEntry[],
  lastTarget: string,
  isOpen: (path: string) => boolean,
): VaultEntry[] {
  const last = normalizeVaultPath(lastTarget);
  const score = (entry: VaultEntry): number => {
    const path = normalizeVaultPath(entry.path ?? "");
    if (last && path === last) return 0;
    return isOpen(path) ? 1 : 2;
  };
  return [...entries].sort((a, b) => score(a) - score(b));
}
