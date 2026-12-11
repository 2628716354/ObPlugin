/**
 * Electron 桥接层：拿到 ipcRenderer / remote，并管理 sendSync / window.close 补丁。
 *
 * Obsidian 桌面端把 electron 挂在 window.electron 上；部分版本只有 @electron/remote。
 * 两条路都尝试，拿不到就返回 null，由控制器降级为原生行为。
 *
 * 补丁必须成对安装/恢复：功能在设置里停用时要能立刻撤销，不留全局副作用。
 */
import { getNodeRequire } from "../../core/node";
import type { ElectronBridge, IpcRendererLike, RemoteLike } from "./types";

/** 读取 window.electron（Obsidian 预加载脚本暴露） */
function windowBridge(): ElectronBridge | null {
  try {
    const electron = (window as unknown as { electron?: ElectronBridge }).electron;
    return electron && (electron.ipcRenderer || electron.remote) ? electron : null;
  } catch {
    return null;
  }
}

/** 通过 node require 兜底 electron / @electron/remote */
function requiredBridge(): ElectronBridge | null {
  const req = getNodeRequire();
  if (!req) return null;

  const bridge: ElectronBridge = {};
  try {
    const electron = req("electron");
    if (electron?.ipcRenderer) bridge.ipcRenderer = electron.ipcRenderer as IpcRendererLike;
    if (electron?.remote) bridge.remote = electron.remote as RemoteLike;
  } catch {
    /* 继续尝试 @electron/remote */
  }
  if (!bridge.remote) {
    try {
      const remote = req("@electron/remote");
      if (remote && (remote.BrowserWindow || remote.getCurrentWindow)) {
        bridge.remote = remote as RemoteLike;
      }
    } catch {
      /* 移动端或新版 Electron 无 remote */
    }
  }
  return bridge.ipcRenderer || bridge.remote ? bridge : null;
}

/** 取得尽可能完整的 electron 能力（window 优先，require 兜底补全） */
export function getElectronBridge(): ElectronBridge | null {
  const fromWindow = windowBridge();
  const fromRequire = requiredBridge();
  if (!fromWindow && !fromRequire) return null;
  return {
    ipcRenderer: fromWindow?.ipcRenderer ?? fromRequire?.ipcRenderer,
    remote: fromWindow?.remote ?? fromRequire?.remote,
  };
}

/** sendSync 的函数签名 */
export type SendSync = IpcRendererLike["sendSync"];

/**
 * 拦截 ipcRenderer.sendSync。handler 返回 undefined 表示「不接管，走原生」；
 * 返回其它值（含 true）直接作为 sendSync 结果返回给 Obsidian。
 */
export function patchSendSync(
  bridge: ElectronBridge,
  handler: (channel: string, args: unknown[]) => unknown,
): (() => void) | null {
  const ipc = bridge.ipcRenderer;
  if (!ipc) return null;

  const original = ipc.sendSync;
  const patched: SendSync = (channel: string, ...args: unknown[]): unknown => {
    const handled = handler(channel, args);
    if (handled !== undefined) return handled;
    return original.call(ipc, channel, ...args);
  };
  ipc.sendSync = patched;

  return () => {
    // 只在仍是我们的补丁时恢复，避免覆盖后来者的 patch
    if (ipc.sendSync === patched) ipc.sendSync = original;
  };
}

/**
 * 拦截 window.close：Obsidian 的「打开另一个仓库」弹窗在 vault-open 成功后
 * 会调用 window.close()。隐藏/唤回模式下当前窗口要保留，所以切换期间要挡住它。
 *
 * onAllow 在「放行」时回调：用于连带关闭（用户真的关掉这个仓库窗口时，
 * 把其它已登记窗口一起关掉，避免 Obsidian 进程残留）。
 */
export function patchWindowClose(shouldBlock: () => boolean, onAllow?: () => void): () => void {
  const original = window.close.bind(window);
  window.close = () => {
    if (shouldBlock()) return;
    onAllow?.();
    original();
  };
  return () => {
    window.close = original;
  };
}
