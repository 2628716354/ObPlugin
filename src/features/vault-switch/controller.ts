/**
 * 仓库切换控制器：把纯逻辑编排成完整的「隐藏/唤回」流程。
 *
 * 流程：
 *  vault-open(path) → 调原生打开 → 定位目标窗口（主进程按仓库路径精确查找 /
 *  新窗口 / 聚焦窗口兜底）→ 把目标窗口搬到当前位置并 show + focus → 当前窗口 hide
 *
 * 关键约定（v1.40.29 修复「来回切换后定位失败 / 命令切换后全部窗口消失」）：
 *  - 定位**不能**只靠 before/after 差异 + focused：被隐藏的仓库窗口不是新窗口，
 *    且 Obsidian 对隐藏窗口只 focus 不 show，来回切换后必然失效。
 *    改用 main-bridge 在主进程逐个 webContents 问「你显示的是哪个仓库」，精确匹配。
 *  - show 目标失败必须回滚（把当前窗口重新 show），绝不能继续 hide 当前窗口，
 *    否则会出现「所有 Obsidian 窗口都消失」。
 *  - hide 当前窗口后校验至少还有一个可见窗口，否则把当前窗口恢复。
 *  - 切换期间挡住 Obsidian 弹窗自动触发的 window.close()；switching 在成功/失败/异常
 *    三条路径都要复位，绝不卡死。
 */
import type { App } from "obsidian";
import {
  SHOW_POLL_INTERVAL_MS,
  SHOW_WAIT_TIMEOUT_MS,
  applyGeometry,
  captureGeometry,
  chooseTargetWindow,
  geometryActions,
  hasVisibleRootWindow,
  normalizeVaultPath,
} from "./core";
import { patchSendSync, patchWindowClose, type SendSync } from "./bridge";
import { getMainWindowBridge, type MainWindowBridge } from "./main-bridge";
import type {
  BrowserWindowLike,
  ElectronBridge,
  RemoteLike,
  VaultEntry,
  VaultList,
  WindowRect,
} from "./types";

/** 注入到控制器的依赖，便于单测；正式运行由 index.ts 组装 */
export interface ControllerDeps {
  app: App;
  bridge: ElectronBridge;
  /** 发送提示（正式实现用 Notice） */
  notify(message: string, duration?: number): void;
  /** 调试日志 */
  log(message: string): void;
  /** 原始 sendSync（保存下来供内部调用，避免走我们自己的补丁） */
  rawSendSync: SendSync;
}

export class VaultSwitchController {
  private switching = false;
  private readonly disposers: Array<() => void> = [];
  private readonly selfId: number;
  private readonly selfWcId: number;
  private readonly selfPath: string;
  private mainBridge: MainWindowBridge | null | undefined;
  /** 供选择器弹窗构造用 */
  readonly app: App;

  constructor(private readonly deps: ControllerDeps) {
    this.app = deps.app;
    const remote = deps.bridge.remote;
    const self = remote ? getCurrentWindowSafe(remote) : null;
    this.selfId = self?.id ?? -1;
    this.selfWcId = self?.webContents?.id ?? -1;
    this.selfPath = normalizeVaultPath(
      (deps.app.vault.adapter as { basePath?: string }).basePath ?? "",
    );
  }

  /** 安装补丁；返回是否具备桌面端能力 */
  install(): boolean {
    const { bridge } = this.deps;
    if (!bridge.ipcRenderer || !bridge.remote) return false;

    const unPatchSend = patchSendSync(bridge, (channel, args) =>
      this.onSendSync(channel, args),
    );
    if (unPatchSend) this.disposers.push(unPatchSend);
    this.disposers.push(patchWindowClose(() => this.switching));

    this.deps.log(`仓库切换已启用：窗口 ${this.selfId} → ${this.selfPath || "(未知路径)"}`);
    return true;
  }

  /** 当前仓库路径（归一化），供命令面板排除自身 */
  getCurrentPath(): string {
    return this.selfPath;
  }

  /**
   * 列出所有已注册的仓库，供命令面板选择。
   * 走 Obsidian 内部的 vault-list IPC 拿注册表；失败返回空数组。
   */
  listVaults(): VaultEntry[] {
    const ipc = this.deps.bridge.ipcRenderer;
    if (!ipc) return [];
    try {
      const raw = this.deps.rawSendSync.call(ipc, "vault-list");
      if (!raw || typeof raw !== "object") return [];
      const result: VaultEntry[] = [];
      for (const [id, entry] of Object.entries(raw as VaultList)) {
        if (!entry || typeof entry.path !== "string") continue;
        result.push({ ...entry, id: entry.id || id });
      }
      return result;
    } catch (error) {
      this.deps.log(`读取仓库列表失败：${String(error)}`);
      return [];
    }
  }

  /** 主动切换（命令面板用）：复用与内置菜单相同的接管流程 */
  switchToVault(path: string): unknown {
    if (this.switching || typeof path !== "string") return undefined;
    return this.switchTo(path, false);
  }

  /** 撤销全部补丁 */
  dispose(): void {
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose();
      } catch (error) {
        this.deps.log(`撤销仓库切换补丁失败：${String(error)}`);
      }
    }
  }

  /** 取主进程定位 helper（缓存，含失败结果） */
  private bridgeToMain(): MainWindowBridge | null {
    if (this.mainBridge !== undefined) return this.mainBridge;
    const remote = this.deps.bridge.remote;
    this.mainBridge = remote ? getMainWindowBridge(remote) : null;
    return this.mainBridge;
  }

  /** sendSync 补丁入口：只接管 vault-open，其余原样放行 */
  private onSendSync(channel: string, args: unknown[]): unknown {
    if (channel !== "vault-open") return undefined;
    if (this.switching) return undefined; // 重入：交给原始实现
    const [target, create] = args;
    if (typeof target !== "string") return undefined;
    return this.switchTo(target, create === true);
  }

  /** 执行一次切换；返回值直接作为 sendSync 结果回给 Obsidian */
  private switchTo(targetPath: string, create: boolean): unknown {
    const remote = this.deps.bridge.remote;
    if (!remote || !this.deps.bridge.ipcRenderer) return undefined;

    if (!create && normalizeVaultPath(targetPath) === this.selfPath) {
      return true; // 目标就是当前仓库，无需切换
    }

    let beforeIds = new Set<number>();
    let geom: ReturnType<typeof captureGeometry> | null = null;
    try {
      const self = getCurrentWindowSafe(remote);
      geom = self ? captureGeometry(self) : null;
      beforeIds = new Set(remote.BrowserWindow.getAllWindows().map((w) => w.id));
    } catch (error) {
      this.deps.log(`采集窗口几何失败：${String(error)}`);
    }

    // 让 Obsidian 按原生逻辑打开/聚焦目标仓库（更新它自己的内部状态）
    const result = this.deps.rawSendSync.call(
      this.deps.bridge.ipcRenderer,
      "vault-open",
      targetPath,
      create,
    );
    if (result !== true) return result;

    this.switching = true;

    try {
      const after = remote.BrowserWindow.getAllWindows();
      const showingExisting = this.findShowingWindow(remote, targetPath);
      const choice = chooseTargetWindow(beforeIds, after, showingExisting, this.selfId);

      if (!choice) {
        this.switching = false;
        this.deps.notify("已打开仓库，但未能接管其窗口，当前窗口保持不变。", 6000);
        return true;
      }

      this.takeOver(choice.window, geom, choice.fresh);
    } catch (error) {
      // 任何意外都不能让 switching 卡死，否则 window.close 会被永久挡住
      this.switching = false;
      this.deps.log(`接管窗口失败：${String(error)}`);
      this.deps.notify("切换时发生错误，已保留当前窗口。", 6000);
    }
    return true;
  }

  /**
   * 定位「正在显示目标仓库」的已有窗口。
   * 主进程按 webContents 问仓库路径（最可靠，覆盖被隐藏的窗口）→ 聚焦窗口兜底。
   */
  private findShowingWindow(
    remote: RemoteLike,
    targetPath: string,
  ): BrowserWindowLike | null {
    const helper = this.bridgeToMain();
    if (helper) {
      try {
        const id = helper.findShowing(targetPath, this.selfWcId);
        if (id >= 0 && id !== this.selfId) {
          const win = this.byId(remote, id);
          if (win && !win.isDestroyed()) return win;
        }
      } catch (error) {
        this.deps.log(`主进程定位窗口失败：${String(error)}`);
      }
    }

    // 兜底：原生 vault-open 对已打开仓库会 focus 它
    const focused = getFocusedWindowSafe(remote);
    if (focused && focused.id !== this.selfId && !focused.isDestroyed()) return focused;
    return null;
  }

  private byId(remote: RemoteLike, id: number): BrowserWindowLike | null {
    try {
      return remote.BrowserWindow.fromId(id);
    } catch {
      return null;
    }
  }

  /**
   * 接管目标窗口：等它显示 → 套用几何 → show + focus → 隐藏当前窗口。
   * show 失败绝不继续隐藏当前窗口（这是「所有窗口消失」的根因）。
   */
  private takeOver(
    target: BrowserWindowLike,
    geom: { maximized: boolean; fullscreen: boolean; rect: WindowRect } | null,
    waitForShow: boolean,
  ): void {
    let settled = false;
    const abort = (message: string): void => {
      if (settled) return;
      settled = true;
      this.switching = false;
      // 回滚：确保当前窗口仍然可见
      this.showSelf();
      if (message) this.deps.notify(message, 6000);
    };

    const finish = (): void => {
      if (settled) return;
      let destroyed = false;
      try {
        destroyed = target.isDestroyed();
      } catch {
        destroyed = true;
      }
      if (destroyed) {
        abort("目标窗口已关闭，已保留当前窗口。");
        return;
      }

      if (geom) applyGeometry(target, geometryActions(geom));

      // show 必须成功；失败就回滚，绝不 hide 当前窗口
      try {
        target.show();
        if (!target.isFullScreen()) target.focus();
      } catch (error) {
        this.deps.log(`显示目标窗口失败：${String(error)}`);
        abort("目标窗口无法显示了，已保留当前窗口。");
        return;
      }

      settled = true;
      // 延迟一帧再隐藏当前窗口，确保目标窗口已在前台
      window.setTimeout(() => {
        this.hideSelf();
        // 兜底：绝不能让所有窗口都不可见
        const remote = this.deps.bridge.remote;
        if (remote) {
          try {
            const windows = remote.BrowserWindow.getAllWindows();
            if (!hasVisibleRootWindow(windows)) {
              this.showSelf();
              try {
                target.show();
                target.focus();
              } catch {
                /* 已尽力 */
              }
              this.deps.log("检测到无可见窗口，已恢复原窗口显示");
            }
          } catch (error) {
            this.deps.log(`可见窗口兜底检查失败：${String(error)}`);
          }
        }
        this.switching = false;
      }, 80);
    };

    if (!waitForShow) {
      finish();
      return;
    }

    const started = Date.now();
    const timer = window.setInterval(() => {
      let destroyed = false;
      let visible = false;
      try {
        destroyed = target.isDestroyed();
        visible = target.isVisible();
      } catch {
        destroyed = true;
      }
      if (destroyed) {
        window.clearInterval(timer);
        abort("目标窗口已关闭，已保留当前窗口。");
        return;
      }
      if (visible || Date.now() - started > SHOW_WAIT_TIMEOUT_MS) {
        window.clearInterval(timer);
        finish();
      }
    }, SHOW_POLL_INTERVAL_MS);
  }

  /** 隐藏当前窗口（用登记的 selfId 精确定位） */
  private hideSelf(): void {
    const remote = this.deps.bridge.remote;
    if (!remote || this.selfId < 0) return;
    try {
      const self = this.byId(remote, this.selfId);
      if (self && !self.isDestroyed()) self.hide();
    } catch (error) {
      this.deps.log(`隐藏当前窗口失败：${String(error)}`);
    }
  }

  /** 恢复当前窗口显示（回滚用） */
  private showSelf(): void {
    const remote = this.deps.bridge.remote;
    if (!remote || this.selfId < 0) return;
    try {
      const self = this.byId(remote, this.selfId);
      if (self && !self.isDestroyed()) {
        self.show();
        self.focus();
      }
    } catch (error) {
      this.deps.log(`恢复当前窗口失败：${String(error)}`);
    }
  }
}

/** 安全拿当前窗口 */
function getCurrentWindowSafe(remote: RemoteLike): BrowserWindowLike | null {
  try {
    return remote.getCurrentWindow();
  } catch {
    return null;
  }
}

/** 安全拿聚焦窗口 */
function getFocusedWindowSafe(remote: RemoteLike): BrowserWindowLike | null {
  try {
    return remote.getFocusedWindow?.() ?? null;
  } catch {
    return null;
  }
}
