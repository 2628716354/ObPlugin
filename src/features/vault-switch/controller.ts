/**
 * 仓库切换控制器：把纯逻辑编排成完整的「隐藏/唤回」流程。
 *
 * 流程：
 *  捕获几何 → 原生 vault-open（让 Obsidian 更新自己的状态）→ 定位目标仓库窗口
 *  → 让目标窗口自己搬到位并显示 → 自己 hide() → 校验还有可见窗口
 *
 * 定位策略（v1.40.33 重写：全部在渲染进程内完成，彻底不碰主进程）：
 *  1. 广播 `who`，正在显示目标仓库的窗口回 `here`（最可靠：窗口自己知道自己是谁）；
 *  2. 各窗口 install 时广播的 `hello` 登记表；
 *  3. 新窗口差异（目标仓库此前未打开 → Obsidian 新开了一个窗口）；
 *  4. 唯一隐藏根窗口（后台只剩一个窗口时，它就是目标）；
 *  5. 聚焦窗口兜底（原生 vault-open 对已打开仓库会 focus 它）。
 *
 * 为什么放弃主进程（v1.40.29~32 连续四版失败的根因）：
 *  Electron 43 移除了 `process.mainModule`，`vm.runInThisContext` 里也拿不到裸 require，
 *  那套「主进程 helper」恒为 null；跨窗口 `fromId().show()` 在 @electron/remote 代理下
 *  同样不可靠。真正的病灶是：目标仓库窗口被 hide 后，原生 vault-open 只会 focus 它，
 *  而隐藏窗口收到 focus 不会显示 —— 用户看到的就是「点了切换一动不动」。
 *  所以必须让**那个窗口自己** show 自己。
 *
 * 其他硬性约定：
 *  - show 必须成功才允许 hide 自己，否则回滚（否则会出现「所有窗口消失」）；
 *  - hide 后校验至少还有一个可见根窗口，否则恢复自己；
 *  - `switching` 在成功/失败/异常三条路径都要复位，绝不卡住 window.close；
 *  - 连带关闭：用户真的关掉一个窗口时广播 close-all，让其它已登记窗口一起关，
 *    否则 hide 掉的窗口会让 Obsidian 进程残留；收到 close-all 后延迟执行，
 *    若原窗口重新发 `hello`（说明是刷新而不是关闭）就取消。
 */
import type { App } from "obsidian";
import {
  SHOW_POLL_INTERVAL_MS,
  VaultWindowRegistry,
  applyGeometry,
  bringToFront,
  captureGeometry,
  hasVisibleRootWindow,
  hiddenRootWindowIds,
  moveVaultLast,
  normalizeVaultPath,
  planGeometry,
} from "./core";
import { patchSendSync, patchWindowClose, type SendSync } from "./bridge";
import {
  openChannel,
  parseMessage,
  type ChannelLike,
  type SwitchMessage,
} from "./channel";
import type { BrowserWindowLike, ElectronBridge, Geometry, RemoteLike, VaultEntry, VaultList } from "./types";

/** 定位新窗口/隐藏窗口的总超时与轮询间隔 */
const LOCATE_TIMEOUT_MS = 1600;
const LOCATE_INTERVAL_MS = 80;
/** 广播询问后等待应答的时间 */
const ASK_TIMEOUT_MS = 350;
/** 等目标窗口回 `taken` 的时间 */
const TAKE_ACK_TIMEOUT_MS = 2200;
/** 等新窗口显示出来的时间 */
const SHOW_TIMEOUT_MS = 1500;
/** hide 自己之前留一点时间，让目标窗口先真正显示 */
const HIDE_DELAY_MS = 90;
/** 改完窗口尺寸后等窗口管理器落定的时间（这些调用在主进程是异步的） */
const GEOMETRY_SETTLE_MS = 70;
/** 收到 close-all 后延迟多久执行（留出「刷新而非关闭」的反悔窗口） */
const CLOSE_ALL_DELAY_MS = 2500;
/** hello 心跳间隔：隐藏窗口的定时器会被节流到 1s，这里宽松些即可 */
const HELLO_INTERVAL_MS = 30000;

type HereMessage = Extract<SwitchMessage, { t: "here" }>;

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
  /** 定位参数，可注入以加速单测 */
  locateTimeoutMs?: number;
  locateIntervalMs?: number;
  askTimeoutMs?: number;
  takeAckTimeoutMs?: number;
  geometrySettleMs?: number;
  /** 插件版本：写进日志与诊断，用来一眼分辨「旧窗口/旧实例」还是新 bug */
  version?: string;
}

function newNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export class VaultSwitchController {
  private switching = false;
  private closing = false;
  private disposed = false;
  private channel: ChannelLike | null = null;
  private helloHeartbeat: number | null = null;
  private pendingCloseAll: { from: number; token: string } | null = null;
  /** 上次切换到的仓库（归一化）：选择弹窗据此把它排首项 */
  private lastTarget = "";
  private readonly disposers: Array<() => void> = [];
  private readonly registry = new VaultWindowRegistry();
  private readonly whoWaiters = new Map<string, (msg: HereMessage) => void>();
  private readonly takeWaiters = new Map<string, (ok: boolean) => void>();
  private readonly selfId: number;
  private readonly selfWcId: number;
  private readonly selfPath: string;
  private readonly locateTimeoutMs: number;
  private readonly locateIntervalMs: number;
  private readonly askTimeoutMs: number;
  private readonly takeAckTimeoutMs: number;
  private readonly geometrySettleMs: number;
  private readonly version: string;
  /** 供选择器弹窗构造用 */
  readonly app: App;

  constructor(private readonly deps: ControllerDeps) {
    this.app = deps.app;
    const remote = deps.bridge.remote;
    const self = remote ? getCurrentWindowSafe(remote) : null;
    this.selfId = self?.id ?? -1;
    this.selfWcId = self?.webContents?.id ?? -1;
    this.selfPath = normalizeVaultPath(this.readOwnPath());
    this.locateTimeoutMs = deps.locateTimeoutMs ?? LOCATE_TIMEOUT_MS;
    this.locateIntervalMs = deps.locateIntervalMs ?? LOCATE_INTERVAL_MS;
    this.askTimeoutMs = deps.askTimeoutMs ?? ASK_TIMEOUT_MS;
    this.takeAckTimeoutMs = deps.takeAckTimeoutMs ?? TAKE_ACK_TIMEOUT_MS;
    this.geometrySettleMs = deps.geometrySettleMs ?? GEOMETRY_SETTLE_MS;
    this.version = deps.version ?? "?";
  }

  /** 安装补丁、开会话通道并向其它窗口登记自己；返回是否具备桌面端能力 */
  install(): boolean {
    const { bridge } = this.deps;
    if (!bridge.ipcRenderer || !bridge.remote) return false;

    const unPatchSend = patchSendSync(bridge, (channel, args) =>
      this.onSendSync(channel, args),
    );
    if (unPatchSend) this.disposers.push(unPatchSend);
    this.disposers.push(
      patchWindowClose(
        () => this.switching,
        () => this.handleSelfClosing(),
      ),
    );

    const unloadHandler = (): void => this.handleSelfClosing();
    window.addEventListener("beforeunload", unloadHandler);
    this.disposers.push(() => window.removeEventListener("beforeunload", unloadHandler));

    this.channel = openChannel();
    if (this.channel) {
      this.channel.onmessage = (event): void => this.onMessage(event.data);
      this.post({ t: "hello", path: this.selfPath, windowId: this.selfId });
      this.helloHeartbeat = window.setInterval(() => {
        this.post({ t: "hello", path: this.selfPath, windowId: this.selfId });
      }, HELLO_INTERVAL_MS);
    } else {
      this.deps.log("窗口间通道不可用，定位只能靠新窗口 / 隐藏窗口兜底");
    }

    this.deps.log(
      `仓库切换已启用 v${this.version}：窗口 ${this.selfId} → ${this.selfPath || "(未知路径)"}`,
    );
    return true;
  }

  /** 当前仓库路径（归一化），供命令面板排除自身 */
  getCurrentPath(): string {
    return this.selfPath;
  }

  /** 上次切换到的仓库（归一化），空串表示还没切过 */
  getLastTarget(): string {
    return this.lastTarget;
  }

  /** 该仓库是否已有窗口在后台（有就能原地秒切，不用新开窗口） */
  isVaultOpen(path: string): boolean {
    const remote = this.deps.bridge.remote;
    if (!remote) return false;
    return !!this.registry.find(path, this.selfId, (id) => this.isAlive(remote, id));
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

  /** 诊断信息：定位失败时一次性看全（命令面板「仓库切换：诊断信息」用） */
  describe(): string {
    const remote = this.deps.bridge.remote;
    const lines: string[] = [
      `版本=${this.version}`,
      `窗口 id=${this.selfId} wc=${this.selfWcId}`,
      `自身路径=${this.selfPath || "(未知)"}`,
      `通道=${this.channel ? "可用" : "不可用"}`,
      `登记表=${this.registry.list().map((e) => `${e.windowId}→${e.path}`).join(" ; ") || "(空)"}`,
      `仓库数=${this.listVaults().length}`,
    ];
    for (const win of this.allWindows(remote)) {
      lines.push(
        `窗口 ${win.id}: visible=${safeBool(() => win.isVisible())} ` +
          `max=${safeBool(() => win.isMaximized())} full=${safeBool(() => win.isFullScreen())} ` +
          `bounds=${safeBounds(() => win.getBounds())}`,
      );
    }
    return lines.join("\n");
  }

  /** 撤销全部补丁 */
  dispose(): void {
    this.disposed = true;
    if (this.helloHeartbeat !== null) {
      window.clearInterval(this.helloHeartbeat);
      this.helloHeartbeat = null;
    }
    if (this.channel) {
      try {
        this.post({ t: "bye", windowId: this.selfId });
        this.channel.close();
      } catch {
        /* 通道已失效 */
      }
      this.channel = null;
    }
    this.registry.forget(this.selfId);
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose();
      } catch (error) {
        this.deps.log(`撤销仓库切换补丁失败：${String(error)}`);
      }
    }
  }

  /** 自身仓库路径：adapter.basePath 最稳（恢复会话后也有效） */
  private readOwnPath(): string {
    try {
      const adapter = this.deps.app.vault?.adapter as { basePath?: string } | undefined;
      return adapter?.basePath ?? "";
    } catch {
      return "";
    }
  }

  private post(message: SwitchMessage): void {
    try {
      this.channel?.postMessage(message);
    } catch (error) {
      this.deps.log(`发送窗口消息失败：${String(error)}`);
    }
  }

  /**
   * sendSync 补丁入口。
   *  - `vault-open`：接管成「隐藏/唤回」；
   *  - `vault-list`：把当前仓库挪到最后，让 Obsidian 自带切换弹窗的目标仓库排首项
   *    （只改返回给渲染层的顺序，其余 channel 一律原样放行）。
   */
  private onSendSync(channel: string, args: unknown[]): unknown {
    if (channel === "vault-list") return this.reorderedVaultList();
    if (channel !== "vault-open") return undefined;
    if (this.switching) return undefined; // 重入：交给原始实现
    const [target, create] = args;
    if (typeof target !== "string") return undefined;
    return this.switchTo(target, create === true);
  }

  /** 供原生切换弹窗使用的重排序；拿不到数据就返回 undefined（走原始实现） */
  private reorderedVaultList(): unknown {
    const ipc = this.deps.bridge.ipcRenderer;
    if (!ipc || !this.selfPath) return undefined;
    try {
      const raw = this.deps.rawSendSync.call(ipc, "vault-list");
      if (!raw || typeof raw !== "object") return undefined;
      return moveVaultLast(raw as VaultList, this.selfPath);
    } catch (error) {
      this.deps.log(`重排仓库列表失败：${String(error)}`);
      return undefined;
    }
  }

  /** 执行一次切换；返回值同步回给 Obsidian（sendSync 要求同步） */
  private switchTo(targetPath: string, create: boolean): unknown {
    const remote = this.deps.bridge.remote;
    if (!remote || !this.deps.bridge.ipcRenderer) return undefined;

    if (!create && normalizeVaultPath(targetPath) === this.selfPath && this.selfPath) {
      return true; // 目标就是当前仓库，无需切换
    }

    this.lastTarget = normalizeVaultPath(targetPath);

    let beforeIds = new Set<number>();
    let geom: Geometry | null = null;
    try {
      const self = getCurrentWindowSafe(remote);
      geom = self ? captureGeometry(self) : null;
      beforeIds = new Set(this.allWindows(remote).map((w) => w.id));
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

    // 接管放到异步流程里，期间保持 switching=true 挡住 Obsidian 的 window.close
    this.switching = true;
    void this.takeOverTarget(targetPath, geom, beforeIds);
    return true;
  }

  /** 定位 + 接管 + 隐藏自己；任何一条失败路径都不 hide 自己 */
  private async takeOverTarget(
    targetPath: string,
    geom: Geometry | null,
    beforeIds: ReadonlySet<number>,
  ): Promise<void> {
    const remote = this.deps.bridge.remote;
    if (!remote) {
      this.switching = false;
      return;
    }

    try {
      const found = await this.locate(targetPath, remote, beforeIds);
      if (!found) {
        // 静默降级：原生 vault-open 已经把仓库打开/聚焦了，弹提示只会误导
        this.deps.log(`未定位到目标仓库窗口，保留原生行为。目标=${targetPath}`);
        this.deps.log(this.describe());
        return;
      }

      let shown = false;
      if (found.viaChannel) {
        // 最靠谱的路径：让目标窗口自己搬位置并显示
        shown = await this.askTakeOver(targetPath, geom);
      }
      if (!shown && found.window) {
        // 兜底：自己动手（新窗口刚建好、插件还没装上时走这里）
        shown = await this.showFromHere(found.window, geom);
        if (shown) {
          // 再补一发，让目标窗口自己对齐（它可能刚装好插件）
          this.post({ t: "take", nonce: newNonce(), path: targetPath, geometry: geom });
        }
      }

      if (!shown) {
        // 这一步是真的失败了（窗口找到了但显示不了），保留当前窗口并给出可操作的提示；
        // 「没定位到」那种情况不提示，因为原生 vault-open 已经切过去了。
        this.deps.log(`目标窗口无法显示，已保留当前窗口。目标=${targetPath}`);
        this.deps.log(this.describe());
        this.deps.notify("目标仓库窗口未能显示，已保留当前窗口。可运行「仓库切换：复制诊断信息」反馈。", 8000);
        return;
      }

      await delay(HIDE_DELAY_MS);
      if (this.disposed) return;
      this.hideSelf();
      this.ensureSomethingVisible();
    } catch (error) {
      this.deps.log(`切换流程异常：${String(error)}`);
    } finally {
      // 成功/失败/异常都要复位，否则 window.close 会被永久挡住
      this.switching = false;
    }
  }

  /**
   * 定位「正在显示目标仓库」的窗口。
   * 通道应答 → 登记表 → 新窗口/唯一隐藏窗口/聚焦窗口（轮询到超时）。
   */
  private async locate(
    targetPath: string,
    remote: RemoteLike,
    beforeIds: ReadonlySet<number>,
  ): Promise<{ window: BrowserWindowLike | null; viaChannel: boolean } | null> {
    const target = normalizeVaultPath(targetPath);

    const answered = await this.askWho(target);
    if (answered) {
      const win = answered.windowId >= 0 ? this.byId(remote, answered.windowId) : null;
      return { window: win, viaChannel: true };
    }

    const recorded = this.registry.find(target, this.selfId, (id) => this.isAlive(remote, id));
    if (recorded) {
      return { window: this.byId(remote, recorded.windowId), viaChannel: true };
    }

    const deadline = Date.now() + this.locateTimeoutMs;
    for (;;) {
      const windows = this.allWindows(remote);
      const fresh = windows.find(
        (win) => !beforeIds.has(win.id) && win.id !== this.selfId && !win.isDestroyed(),
      );
      if (fresh) return { window: fresh, viaChannel: false };

      const focused = getFocusedWindowSafe(remote);
      if (focused && focused.id !== this.selfId && !focused.isDestroyed()) {
        return { window: focused, viaChannel: false };
      }

      if (Date.now() > deadline || this.disposed) break;
      await delay(this.locateIntervalMs);
    }

    // 最后手段：后台恰好只剩一个隐藏根窗口时，它就是目标。
    // 必须放到超时之后：切换途中可能还有别的仓库窗口藏着，提前猜会显示错仓库。
    const hidden = hiddenRootWindowIds(this.allWindows(remote), this.selfId);
    if (hidden.length === 1) {
      const only = this.byId(remote, hidden[0]);
      if (only) return { window: only, viaChannel: false };
    }
    return null;
  }

  /** 广播询问：谁在显示目标仓库？收集应答，超时返回 null */
  private askWho(target: string): Promise<HereMessage | null> {
    if (!this.channel) return Promise.resolve(null);
    const nonce = newNonce();
    return new Promise<HereMessage | null>((resolve) => {
      const timer = window.setTimeout(() => {
        this.whoWaiters.delete(nonce);
        resolve(null);
      }, this.askTimeoutMs);
      this.whoWaiters.set(nonce, (msg) => {
        if (normalizeVaultPath(msg.path) !== target) return;
        window.clearTimeout(timer);
        this.whoWaiters.delete(nonce);
        resolve(msg);
      });
      this.post({ t: "who", nonce });
    });
  }

  /** 请目标窗口自己搬到位并显示，等它回 `taken` */
  private askTakeOver(targetPath: string, geom: Geometry | null): Promise<boolean> {
    if (!this.channel) return Promise.resolve(false);
    const nonce = newNonce();
    return new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        this.takeWaiters.delete(nonce);
        resolve(false);
      }, this.takeAckTimeoutMs);
      this.takeWaiters.set(nonce, (ok) => {
        if (!ok) return; // 目标说不行，继续等别的窗口
        window.clearTimeout(timer);
        this.takeWaiters.delete(nonce);
        resolve(true);
      });
      this.post({ t: "take", nonce, path: targetPath, geometry: geom });
    });
  }

  /** 自己动手把目标窗口搬到位：套几何 → 显示 → 等它真的可见 */
  private async showFromHere(target: BrowserWindowLike, geom: Geometry | null): Promise<boolean> {
    try {
      if (target.isDestroyed()) return false;
      if (geom) {
        const actions = planGeometry(captureGeometry(target), geom);
        if (actions.length) {
          applyGeometry(target, actions);
          await delay(this.geometrySettleMs);
        }
      }
      if (this.disposed) return false;
      bringToFront(target);
    } catch (error) {
      this.deps.log(`显示目标窗口失败：${String(error)}`);
      return false;
    }

    const deadline = Date.now() + SHOW_TIMEOUT_MS;
    for (;;) {
      if (this.disposed) return false;
      try {
        if (target.isDestroyed()) return false;
        if (target.isVisible()) return true;
      } catch {
        return false;
      }
      if (Date.now() > deadline) return false;
      await delay(SHOW_POLL_INTERVAL_MS);
    }
  }

  private onMessage(raw: unknown): void {
    const msg = parseMessage(raw);
    if (!msg) return;
    switch (msg.t) {
      case "hello":
        this.registry.record(msg.windowId, msg.path);
        // 收到同一窗口的 hello：说明它是「刷新」而不是「关闭」，取消连带关闭
        if (this.pendingCloseAll && this.pendingCloseAll.from === msg.windowId) {
          this.pendingCloseAll = null;
        }
        break;
      case "bye":
        this.registry.forget(msg.windowId);
        break;
      case "who":
        if (this.selfPath) {
          this.post({ t: "here", nonce: msg.nonce, path: this.selfPath, windowId: this.selfId });
        }
        break;
      case "here":
        this.whoWaiters.get(msg.nonce)?.(msg);
        break;
      case "take":
        this.serveTake(msg);
        break;
      case "taken": {
        const waiter = this.takeWaiters.get(msg.nonce);
        if (waiter) waiter(msg.ok);
        break;
      }
      case "close-all":
        this.onCloseAll(msg.from);
        break;
    }
  }

  /**
   * 别的窗口请我显示自己。
   * 这里是「隐藏窗口能被唤回」的核心：只有窗口自己能可靠地 show 自己。
   *
   * 几何只做**必要**的调整（`planGeometry`）：两个窗口都最大化、位置一样时一条动作都不下发，
   * 避免 unmaximize → setBounds → maximize 那串异步窗口操作让窗口先闪一下再跳到位。
   */
  private serveTake(msg: Extract<SwitchMessage, { t: "take" }>): void {
    void this.applyTake(msg);
  }

  private async applyTake(msg: Extract<SwitchMessage, { t: "take" }>): Promise<void> {
    if (!this.selfPath) return;
    if (normalizeVaultPath(msg.path) !== this.selfPath) return;
    const remote = this.deps.bridge.remote;
    const self = remote ? getCurrentWindowSafe(remote) : null;
    let ok = false;
    if (self) {
      try {
        if (msg.geometry) {
          const actions = planGeometry(captureGeometry(self), msg.geometry);
          if (actions.length) {
            applyGeometry(self, actions);
            // 这些调用在主进程是异步的：show 往往早于 resize 生效，会看到「旧尺寸闪一下再跳位」。
            // 等它落定再显示，观感才是一次干净的切换。
            await delay(this.geometrySettleMs);
          }
        }
        if (this.disposed) return;
        bringToFront(self);
        ok = self.isVisible();
      } catch (error) {
        this.deps.log(`响应唤回失败：${String(error)}`);
      }
    }
    this.post({ t: "taken", nonce: msg.nonce, ok });
    if (ok) {
      this.deps.log(`已被唤回显示：窗口 ${this.selfId} → ${this.selfPath}`);
    }
  }

  /** 收到连带关闭请求：延迟执行，期间若有该窗口的 hello 就说明是刷新，取消 */
  private onCloseAll(from: number): void {
    if (this.closing || this.disposed) return;
    if (from === this.selfId && this.selfId >= 0) return;
    const token = `${from}:${Date.now()}`;
    this.pendingCloseAll = { from, token };
    window.setTimeout(() => {
      if (this.disposed || this.closing) return;
      if (this.pendingCloseAll?.token !== token) return; // 被 hello 取消
      this.pendingCloseAll = null;
      this.deps.log("主窗口已关闭，连带关闭本窗口");
      this.closeSelf();
    }, CLOSE_ALL_DELAY_MS);
  }

  /**
   * 本窗口正在关闭（用户真的关了，或被连带关闭）。
   * 只有可见窗口才广播：隐藏窗口的卸载多半是「退出应用」，没必要再级联。
   */
  private handleSelfClosing(): void {
    if (this.closing) return;
    this.closing = true;
    if (!this.isSelfVisible()) return;
    this.post({ t: "close-all", from: this.selfId });
  }

  private isSelfVisible(): boolean {
    const remote = this.deps.bridge.remote;
    if (!remote) return false;
    const self = getCurrentWindowSafe(remote);
    try {
      return !!self && !self.isDestroyed() && self.isVisible();
    } catch {
      return false;
    }
  }

  private closeSelf(): void {
    const remote = this.deps.bridge.remote;
    if (!remote) return;
    this.closing = true;
    try {
      const self = getCurrentWindowSafe(remote);
      if (!self || self.isDestroyed()) return;
      if (typeof self.close === "function") self.close();
      else window.close();
    } catch (error) {
      this.deps.log(`连带关闭失败：${String(error)}`);
    }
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
      if (self && !self.isDestroyed()) bringToFront(self);
    } catch (error) {
      this.deps.log(`恢复当前窗口失败：${String(error)}`);
    }
  }

  /** 兜底：绝不能让所有窗口都不可见 */
  private ensureSomethingVisible(): void {
    const remote = this.deps.bridge.remote;
    if (!remote) return;
    try {
      if (hasVisibleRootWindow(this.allWindows(remote))) return;
      this.deps.log("检测到无可见窗口，已恢复原窗口显示");
      this.showSelf();
    } catch (error) {
      this.deps.log(`可见窗口兜底检查失败：${String(error)}`);
    }
  }

  private allWindows(remote: RemoteLike | undefined): BrowserWindowLike[] {
    if (!remote) return [];
    try {
      return remote.BrowserWindow.getAllWindows();
    } catch {
      return [];
    }
  }

  private byId(remote: RemoteLike, id: number): BrowserWindowLike | null {
    try {
      return remote.BrowserWindow.fromId(id);
    } catch {
      return null;
    }
  }

  private isAlive(remote: RemoteLike, id: number): boolean {
    const win = this.byId(remote, id);
    if (!win) return false;
    try {
      return !win.isDestroyed();
    } catch {
      return false;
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

function safeBool(read: () => boolean): string {
  try {
    return String(read());
  } catch {
    return "?";
  }
}

function safeBounds(read: () => { x: number; y: number; width: number; height: number }): string {
  try {
    const rect = read();
    return `${rect.x},${rect.y} ${rect.width}×${rect.height}`;
  } catch {
    return "?";
  }
}
