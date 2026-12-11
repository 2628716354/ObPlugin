/**
 * 仓库切换控制器：把纯逻辑编排成完整的「隐藏/唤回」流程。
 *
 * 流程：
 *  vault-open(path) → 调原生打开 → （重试）定位目标窗口 → 几何接管 → show 目标 / hide 当前
 *
 * 关键约定（v1.40.30 修复「正常切换误报提示 / 命令切换要按两次」）：
 *  - vault-open 刚返回时目标窗口可能还没就绪，定位做**短轮询重试**（默认 8×80ms）。
 *    单次判定会误报「未能接管」，命令切换则表现为要按两次。
 *  - 定位多源：主进程自维护表（窗口 id→路径）+ Obsidian vault handler + 新窗口差异 + 聚焦窗口。
 *  - 重试耗尽仍找不到时**静默降级**（只写日志，不弹提示）：原生 vault-open 已经把仓库
 *    打开/聚焦了，弹「未能接管」只会误导。
 *  - show 目标失败必须回滚（把当前窗口重新 show），绝不能继续 hide 当前窗口。
 *  - hide 后校验至少还有一个可见窗口，否则把当前窗口恢复。
 *  - switching 在成功/失败/异常三条路径都要复位，绝不卡住 window.close。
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

/** 定位重试次数与间隔：覆盖 vault-open 后窗口/映射就绪的短暂延迟 */
const LOCATE_RETRIES = 8;
const LOCATE_INTERVAL_MS = 80;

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
  /** 定位重试参数，可注入以加速单测；默认 8×80ms */
  locateRetries?: number;
  locateIntervalMs?: number;
}

export class VaultSwitchController {
  private switching = false;
  private readonly disposers: Array<() => void> = [];
  private readonly selfId: number;
  private readonly selfWcId: number;
  private readonly selfPath: string;
  private readonly locateRetries: number;
  private readonly locateIntervalMs: number;
  private mainBridge: MainWindowBridge | null | undefined;
  /** 供选择器弹窗构造用 */
  readonly app: App;

  constructor(private readonly deps: ControllerDeps) {
    this.app = deps.app;
    const remote = deps.bridge.remote;
    const self = remote ? getCurrentWindowSafe(remote) : null;
    this.selfId = self?.id ?? -1;
    this.selfWcId = self?.webContents?.id ?? -1;
    // 当前仓库路径：优先问主进程（比 adapter.basePath 可靠，恢复会话后尤其），兜底 adapter
    let ownPath = (deps.app.vault.adapter as { basePath?: string }).basePath ?? "";
    const helper = remote ? getMainWindowBridge(remote) : null;
    if (helper && this.selfWcId >= 0) {
      try {
        const fromMain = helper.pathForWc(this.selfWcId);
        if (fromMain) ownPath = fromMain;
      } catch {
        /* 保留 adapter 兜底 */
      }
    }
    this.selfPath = normalizeVaultPath(ownPath);
    this.locateRetries = deps.locateRetries ?? LOCATE_RETRIES;
    this.locateIntervalMs = deps.locateIntervalMs ?? LOCATE_INTERVAL_MS;
  }

  /** 安装补丁并登记本窗口；返回是否具备桌面端能力 */
  install(): boolean {
    const { bridge } = this.deps;
    if (!bridge.ipcRenderer || !bridge.remote) return false;

    // 让主进程知道「这个窗口显示的是哪个仓库」，切回隐藏窗口时据此精确定位
    const main = this.bridgeToMain();
    if (main) main.register(this.selfId, this.selfPath);
    else this.deps.log("警告：未取得主进程 helper，窗口定位将只能靠新窗口/聚焦兜底");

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

  /** 执行一次切换；返回值同步回给 Obsidian（sendSync 要求同步） */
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

    // 定位与接管放到异步流程里，期间保持 switching=true 挡住 Obsidian 的 window.close
    this.switching = true;
    this.locateAndTakeOver(targetPath, geom, beforeIds, 0);
    return true;
  }

  /**
   * 带重试的定位 + 接管。
   * 每次尝试多源定位；未找到就隔一小会儿再试，给窗口加载/映射更新留出时间。
   * 重试耗尽仍找不到时静默降级（原生 vault-open 已完成切换），不弹误导提示。
   */
  private locateAndTakeOver(
    targetPath: string,
    geom: ReturnType<typeof captureGeometry> | null,
    beforeIds: ReadonlySet<number>,
    attempt: number,
  ): void {
    const remote = this.deps.bridge.remote;
    if (!remote) {
      this.switching = false;
      return;
    }

    let found = false;
    try {
      const after = remote.BrowserWindow.getAllWindows();
      const showingExisting = this.findShowingWindow(remote, targetPath);
      const choice = chooseTargetWindow(beforeIds, after, showingExisting, this.selfId);
      if (choice) {
        found = true;
        this.takeOver(choice.window, geom, choice.fresh);
      }
    } catch (error) {
      this.deps.log(`第 ${attempt + 1} 次定位窗口失败：${String(error)}`);
    }

    if (found) return; // takeOver 内部负责复位 switching

    if (attempt < this.locateRetries - 1) {
      window.setTimeout(() => {
        this.locateAndTakeOver(targetPath, geom, beforeIds, attempt + 1);
      }, this.locateIntervalMs);
      return;
    }

    // 重试耗尽：静默降级。原生 vault-open 已经打开/聚焦目标，弹提示只会误导。
    // 但打一条诊断日志（含所有窗口的 vault 信息），便于排查定位为何失败。
    try {
      const helper = this.bridgeToMain();
      const windows = helper ? JSON.stringify(helper.windows()) : "(无主进程 helper)";
      this.deps.log(
        `未能接管仓库窗口，保留原生切换。目标=${targetPath} selfId=${this.selfId} ` +
          `selfWcId=${this.selfWcId} selfPath=${this.selfPath} 窗口=${windows}`,
      );
    } catch (error) {
      this.deps.log(`未能接管仓库窗口（诊断失败）：${String(error)}`);
    }
    this.switching = false;
  }

  /**
   * 定位「正在显示目标仓库」的已有窗口。
   * 多源：主进程自维护表 → Obsidian vault handler → 聚焦窗口兜底。
   */
  private findShowingWindow(
    remote: RemoteLike,
    targetPath: string,
  ): BrowserWindowLike | null {
    const helper = this.bridgeToMain();
    if (helper) {
      // 源 1：自维护表（每个窗口 install 时写入，校验存活）
      try {
        const id = helper.findByPath(targetPath, this.selfId);
        if (id >= 0 && id !== this.selfId) {
          const win = this.byId(remote, id);
          if (win && !win.isDestroyed()) return win;
        }
      } catch (error) {
        this.deps.log(`自维护表定位失败：${String(error)}`);
      }

      // 源 2：按 vault id 定位（Same Window 验证过的稳定方式）
      try {
        const vaultId = this.findVaultId(helper, targetPath);
        if (vaultId) {
          const id = helper.findShowingById(vaultId, this.selfWcId);
          if (id >= 0 && id !== this.selfId) {
            const win = this.byId(remote, id);
            if (win && !win.isDestroyed()) return win;
          }
        }
      } catch (error) {
        this.deps.log(`按 vault id 定位失败：${String(error)}`);
      }
    }

    // 源 3：聚焦窗口兜底（原生 vault-open 对已打开仓库会 focus 它）
    const focused = getFocusedWindowSafe(remote);
    if (focused && focused.id !== this.selfId && !focused.isDestroyed()) return focused;
    return null;
  }

  /** 从 Obsidian vault 注册表按路径找 vault id（复用 core 的归一化比较） */
  private findVaultId(helper: MainWindowBridge, targetPath: string): string {
    try {
      const list = JSON.parse(helper.vaultsJson()) as VaultList;
      for (const [id, entry] of Object.entries(list)) {
        if (!entry) continue;
        if (normalizeVaultPath(entry.path ?? "") === normalizeVaultPath(targetPath)) return id;
      }
    } catch (error) {
      this.deps.log(`读取 vault 注册表失败：${String(error)}`);
    }
    return "";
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
      this.showSelf(); // 回滚：确保当前窗口仍然可见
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
        abort("目标窗口无法显示，已保留当前窗口。");
        return;
      }

      settled = true;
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
