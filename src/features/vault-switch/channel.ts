/**
 * 窗口间消息通道：让 Obsidian 各窗口互相知道「我是哪个仓库的窗口」，并互相使唤。
 *
 * 为什么不用主进程（v1.40.33 定位到的根因）：
 *  - Electron 43 移除了 `process.mainModule`，`vm.runInThisContext` 的主进程上下文里
 *    也拿不到裸 `require`，所以 v1.40.29~32 那套「主进程 helper」恒为 null，
 *    四版都没能定位到窗口。
 *  - 跨窗口操作别人的 BrowserWindow（`fromId(id).show()`）在 @electron/remote 代理下
 *    也不可靠，报错会被吞掉。
 *
 * 改用 BroadcastChannel：Obsidian 各仓库窗口同源（`app://obsidian.md`），
 * 通道天然跨窗口。每个窗口只操作**自己的**窗口对象，要别人显示/搬位置就发条消息
 * 让它自己动手 —— 不碰 Electron 内部，也不依赖窗口 id。
 *
 * 消息一律经过 parseMessage 校验：通道是全局的，宁可丢弃也不让脏数据改窗口状态。
 */
import type { Geometry } from "./types";

/** 通道名固定，各窗口据此会合 */
export const CHANNEL_NAME = "obplugin-vault-switch";

/** 通道上的消息 */
export type SwitchMessage =
  /** 我是仓库 path 的窗口（install 时 + 心跳重发） */
  | { t: "hello"; path: string; windowId: number }
  /** 本窗口卸载插件了，把我从登记表删掉 */
  | { t: "bye"; windowId: number }
  /** 谁在显示仓库？（不带 path：让各窗口自己比对，避免路径写法差异导致漏应答） */
  | { t: "who"; nonce: string }
  /** 我显示的正是这个仓库 */
  | { t: "here"; nonce: string; path: string; windowId: number }
  /** 请显示该仓库的窗口把自己搬到位并显示（geometry 为空则只显示） */
  | { t: "take"; nonce: string; path: string; geometry: Geometry | null }
  /** 我已完成显示 */
  | { t: "taken"; nonce: string; ok: boolean }
  /** 用户真的关掉了一个窗口，其它窗口一起关 */
  | { t: "close-all"; from: number };

/** BroadcastChannel 的最小接口，便于单测替换 */
export interface ChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

/** 通道名 → 平台能力；不支持时返回 null（老 Electron / 非桌面端） */
export function openChannel(
  factory?: (name: string) => ChannelLike,
): ChannelLike | null {
  try {
    const create =
      factory ??
      (typeof BroadcastChannel === "function"
        ? (name: string) => new BroadcastChannel(name) as unknown as ChannelLike
        : null);
    if (!create) return null;
    const channel = create(CHANNEL_NAME);
    return channel && typeof channel.postMessage === "function" ? channel : null;
  } catch {
    return null;
  }
}

function isRect(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const rect = value as Record<string, unknown>;
  return (
    typeof rect.x === "number" &&
    typeof rect.y === "number" &&
    typeof rect.width === "number" &&
    typeof rect.height === "number"
  );
}

export function isGeometry(value: unknown): value is Geometry {
  if (!value || typeof value !== "object") return false;
  const geom = value as Record<string, unknown>;
  return typeof geom.maximized === "boolean" && typeof geom.fullscreen === "boolean" && isRect(geom.rect);
}

/**
 * 校验并还原一条消息。
 * 通道里可能有别的插件/旧版本发来的东西，形状不对一律返回 null 丢弃。
 */
export function parseMessage(raw: unknown): SwitchMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const msg = raw as Record<string, unknown>;
  switch (msg.t) {
    case "hello":
    case "here":
      if (typeof msg.path !== "string" || typeof msg.windowId !== "number") return null;
      return msg.t === "hello"
        ? { t: "hello", path: msg.path, windowId: msg.windowId }
        : { t: "here", nonce: String(msg.nonce ?? ""), path: msg.path, windowId: msg.windowId };
    case "bye":
      if (typeof msg.windowId !== "number") return null;
      return { t: "bye", windowId: msg.windowId };
    case "who":
      if (typeof msg.nonce !== "string" || !msg.nonce) return null;
      return { t: "who", nonce: msg.nonce };
    case "take":
      if (typeof msg.nonce !== "string" || !msg.nonce || typeof msg.path !== "string") return null;
      if (msg.geometry !== null && !isGeometry(msg.geometry)) return null;
      return { t: "take", nonce: msg.nonce, path: msg.path, geometry: msg.geometry };
    case "taken":
      if (typeof msg.nonce !== "string" || !msg.nonce) return null;
      return { t: "taken", nonce: msg.nonce, ok: msg.ok === true };
    case "close-all":
      if (typeof msg.from !== "number") return null;
      return { t: "close-all", from: msg.from };
    default:
      return null;
  }
}
