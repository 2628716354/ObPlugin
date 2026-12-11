/**
 * 仓库切换控制器：把纯逻辑编排成完整的「隐藏/唤回」流程。
 *
 * 流程：
 *  vault-open(path) → 调原生打开 → 定位目标窗口（新窗口 / 已开隐藏窗口 / 聚焦窗口）
 *  → 把目标窗口搬到当前位置并 show + focus → 当前窗口 hide（不关闭）
 *
 * 关键约定：
 *  - 切换期间挡住 Obsidian 弹窗自动触发的 window.close()；
 *  - 每个仓库窗口都写一份「窗口 id → 仓库路径」到主进程全局表，
 *    用于切回已隐藏的仓库（此时 Obsidian 只 focus 隐藏窗口，未必 show）；
 *  - 任何一步失败都降级，绝不把用户困在没有窗口的状态里。
 */
import type { App } from "obsidian";
import {
  SHOW_POLL_INTERVAL_MS,
  SHOW_WAIT_TIMEOUT_MS,
  applyGeometry,
  captureGeometry,
  chooseTargetWindow,
  geometryActions,
  normalizeVaultPath,
} from "./core";
import { patchSendSync, patchWindowClose, type SendSync } from "./bridge";
import type {
  BrowserWindowLike,
  ElectronBridge,
  RemoteLike,
  VaultEntry,
  VaultList,
  WindowRect,
} from "./types";

/** 主进程里共享的「窗口 id → 仓库路径」映射（各窗口插件实例共用） */
const GLOBAL_KEY = "__obpluginVaultWindows";
interface WindowRecord {
  path: string;
  webContentsId: number;
}
type GlobalWindowMap = Record<string, WindowRecord>;

/** 在主进程执行、返回映射读写接口的代码（幂等，多次调用共享同一份全局对象） */
const MAP_CODE = String.raw`(function () {
  var KEY = ${JSON.stringify(GLOBAL_KEY)};
  var g = globalThis;
  if (!g[KEY]) g[KEY] = {};
  return {
    set: function (id, rec) { g[KEY][String(id)] = rec; return true; },
    get: function () { return JSON.parse(JSON.stringify(g[KEY])); }
  };
})()`;

interface MapApi {
  set(id: number, record: WindowRecord): boolean;
  get(): GlobalWindowMap;
}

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
  private readonly selfPath: string;
  private mapApi: MapApi | null = null;
  /** 供选择器弹窗构造用 */
  readonly app: App;

  constructor(private readonly deps: ControllerDeps) {
    this.app = deps.app;
    const remote = deps.bridge.remote;
    this.selfId = remote ? getCurrentWindowSafe(remote)?.id ?? -1 : -1;
    this.selfPath = normalizeVaultPath(
      (deps.app.vault.adapter as { basePath?: string }).basePath ?? "",
    );
  }

  /** 安装补丁并登记本窗口；返回是否具备桌面端能力 */
  install(): boolean {
    const { bridge } = this.deps;
    if (!bridge.ipcRenderer || !bridge.remote) return false;

    this.registerSelfWindow();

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

  /** 取得主进程映射读写接口；失败返回 null（降级到 fresh/focused 兜底） */
  private mainMap(): MapApi | null {
    if (this.mapApi) return this.mapApi;
    const remote = this.deps.bridge.remote;
    if (!remote) return null;
    try {
      const vm = (remote as unknown as { require(id: string): unknown }).require("vm") as {
        runInThisContext(code: string): unknown;
      };
      const api = vm.runInThisContext(MAP_CODE) as MapApi | undefined;
      if (api && typeof api.set === "function" && typeof api.get === "function") {
        this.mapApi = api;
        return api;
      }
    } catch {
      /* 无 vm / 主进程 hook 不可用 */
    }
    return null;
  }

  /** 登记「窗口 id → 仓库路径」到主进程全局表 */
  private registerSelfWindow(): void {
    if (this.selfId < 0 || !this.selfPath) return;
    const map = this.mainMap();
    if (!map) return;
    try {
      map.set(this.selfId, {
        path: this.selfPath,
        webContentsId: getCurrentWindowSafe(this.deps.bridge.remote!)?.webContents?.id ?? -1,
      });
    } catch (error) {
      this.deps.log(`登记窗口映射失败：${String(error)}`);
    }
  }

  /** 从全局映射按路径找窗口 id */
  private findKnownWindowId(path: string): number | null {
    const map = this.mainMap();
    if (!map) return null;
    try {
      const records = map.get();
      const target = normalizeVaultPath(path);
      for (const [id, record] of Object.entries(records)) {
        if (record && normalizeVaultPath(record.path ?? "") === target) {
          const numeric = Number(id);
          if (Number.isFinite(numeric)) return numeric;
        }
      }
    } catch {
      /* 读取失败走兜底 */
    }
    return null;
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

  /** 定位「正在显示目标仓库」的已有窗口：全局映射 → 聚焦窗口兜底 */
  private findShowingWindow(
    remote: RemoteLike,
    targetPath: string,
  ): BrowserWindowLike | null {
    const knownId = this.findKnownWindowId(targetPath);
    if (knownId !== null && knownId !== this.selfId) {
      const known = this.byId(remote, knownId);
      if (known && !known.isDestroyed()) return known;
    }

    // 聚焦窗口兜底：原生 vault-open 对已打开仓库会 focus 它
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
   * 接管目标窗口：等它显示出来 → 套用几何 → show + focus → 隐藏当前窗口。
   * 全程保持 switching=true，挡住 Obsidian 的自动 window.close()。
   */
  private takeOver(
    target: BrowserWindowLike,
    geom: { maximized: boolean; fullscreen: boolean; rect: WindowRect } | null,
    waitForShow: boolean,
  ): void {
    let settled = false;
    const abort = (): void => {
      if (settled) return;
      settled = true;
      this.switching = false;
      this.deps.notify("目标窗口未能显示，已保留当前窗口。", 6000);
    };

    const finish = (): void => {
      if (settled) return;
      // 目标窗口已销毁：绝不隐藏当前窗口，否则用户会失去唯一可见窗口
      let destroyed = false;
      try {
        destroyed = target.isDestroyed();
      } catch {
        destroyed = true;
      }
      if (destroyed) {
        abort();
        return;
      }
      settled = true;

      if (geom) applyGeometry(target, geometryActions(geom));
      try {
        target.show();
        if (!target.isFullScreen()) target.focus();
      } catch (error) {
        this.deps.log(`显示目标窗口失败：${String(error)}`);
      }

      // 延迟一帧再隐藏当前窗口，确保目标窗口已经在前台，避免短暂黑屏
      window.setTimeout(() => {
        this.hideSelf();
        this.switching = false;
      }, 60);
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
        abort();
        return;
      }
      if (visible || Date.now() - started > SHOW_WAIT_TIMEOUT_MS) {
        window.clearInterval(timer);
        finish();
      }
    }, SHOW_POLL_INTERVAL_MS);
  }

  /** 隐藏当前窗口（用登记的 selfId 精确定位，避免切换中 getCurrentWindow 变化） */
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
