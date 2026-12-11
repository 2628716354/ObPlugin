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
  TargetChoice,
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
 * 从所有窗口里选出「正在显示目标仓库」的那个窗口。
 *
 * 优先排除自己（当前窗口）；如果只有一个候选且它就是自己，返回 null。
 * 判定依据由外部传入 isTarget(win)，通常基于主进程的 vault IPC 映射。
 */
export function chooseWindowShowingVault(
  windows: readonly BrowserWindowLike[],
  selfWebContentsId: number,
  isTarget: (win: BrowserWindowLike) => boolean,
): BrowserWindowLike | null {
  for (const win of windows) {
    if (!isRootWindow(win, selfWebContentsId)) continue;
    try {
      if (isTarget(win)) return win;
    } catch {
      /* 单个窗口判定失败不影响其它窗口 */
    }
  }
  return null;
}

/**
 * 选出要接管的窗口。
 *  1. 优先「新出现的窗口」（vault-open 前没有、之后有）——目标仓库此前未打开；
 *  2. 其次「正在显示目标仓库的已有窗口」——目标仓库此前已打开，Obsidian 只是聚焦它；
 *  3. 都没有则 null，调用方降级提示。
 */
export function chooseTargetWindow(
  beforeIds: ReadonlySet<number>,
  after: readonly BrowserWindowLike[],
  showingExisting: BrowserWindowLike | null,
  selfId: number,
): TargetChoice | null {
  const fresh = after.find(
    (win) => !beforeIds.has(win.id) && win.id !== selfId && !win.isDestroyed(),
  );
  if (fresh) return { window: fresh, fresh: true };
  if (showingExisting && showingExisting.id !== selfId && !showingExisting.isDestroyed()) {
    return { window: showingExisting, fresh: false };
  }
  return null;
}

/** 采集当前窗口几何；最大化/全屏时用还原态矩形，避免把放大后的尺寸套给目标窗口 */
export function captureGeometry(win: BrowserWindowLike): Geometry {
  const maximized = win.isMaximized();
  const fullscreen = win.isFullScreen();
  let rect: WindowRect;
  try {
    rect = maximized || fullscreen ? win.getNormalBounds() : win.getBounds();
  } catch {
    rect = win.getBounds();
  }
  return { maximized, fullscreen, rect: { ...rect } };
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

export function geometryActions(geom: Geometry): GeometryAction[] {
  const actions: GeometryAction[] = [];

  // 先归一化目标窗口自身的状态，避免它原本最大化/全屏时 setBounds 不生效
  actions.push({ kind: "unmaximize" });
  actions.push({ kind: "setFullScreen", flag: false });
  actions.push({ kind: "setBounds", rect: { ...geom.rect } });

  if (geom.maximized) {
    actions.push({ kind: "maximize" });
  } else if (geom.fullscreen) {
    actions.push({ kind: "setFullScreen", flag: true });
  }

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
