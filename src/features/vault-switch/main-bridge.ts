/**
 * 主进程窗口定位桥：多源定位「显示目标仓库的窗口」。
 *
 * 两个来源单独都不可靠，合起来 + 重试才稳：
 *  1. 自维护表 `窗口 id → 仓库路径`：每个窗口实例 install 时主动写入；
 *     读取时用 BrowserWindow.fromId 校验存活，避免残留失效 id。
 *  2. Obsidian 自己的 vault IPC handler：逐个 webContents 问「你显示哪个仓库」。
 *
 * 为什么需要重试：原生 vault-open 刚返回时，目标窗口（尤其刚创建的）的
 * webContents 仓库归属可能还没更新完，单次判定会误报「未能接管」，命令切换
 * 则表现为要按两次才能切。
 *
 * 不改 Obsidian 的 IPC listener、不改 vault registry；内部结构不符预期返回 null。
 */
import type { RemoteLike } from "./types";

/** 主进程 helper 暴露的能力 */
export interface MainWindowBridge {
  /** 登记本窗口显示的仓库（每个窗口实例 install 时调用） */
  register(windowId: number, path: string): void;
  /** 从自维护表按仓库路径找窗口 id；找不到或已销毁返回 -1 */
  findByPath(path: string, excludeWindowId: number): number;
  /** 问 Obsidian 的 vault handler，找显示目标仓库的窗口 id；找不到返回 -1 */
  findShowing(targetPath: string, excludeWcId: number): number;
  /** 列出所有根窗口，调试/兜底用 */
  windows(): Array<{ id: number; wcId: number; ownPath: string; obsidianPath: string }>;
}

/**
 * 在 Obsidian 主进程执行的代码。用 IIFE 返回 helper 对象。
 * 幂等：globalThis 上的表只建一次，多次 runInThisContext 共享同一份。
 */
export const MAIN_CODE = String.raw`(function () {
  var electron = null;
  try { electron = require("electron"); } catch (e) {}
  var ipcMain = (electron && electron.ipcMain);
  var BrowserWindow = (electron && electron.BrowserWindow);
  if (!ipcMain && typeof globalThis !== "undefined" && globalThis.ipcMain) ipcMain = globalThis.ipcMain;
  if (!BrowserWindow && typeof globalThis !== "undefined" && globalThis.BrowserWindow) BrowserWindow = globalThis.BrowserWindow;
  if (!ipcMain || !BrowserWindow) return null;

  var KEY = "__obpluginVaultWindowsV2";
  var g = globalThis;
  if (!g[KEY]) g[KEY] = {};
  var map = g[KEY];

  function normalize(p) {
    return String(p || "").replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  }
  function liveWindow(id) {
    try {
      var w = BrowserWindow.fromId(id);
      if (w && !w.isDestroyed()) return w;
    } catch (e) {}
    return null;
  }
  function register(windowId, path) {
    map[String(windowId)] = normalize(path);
  }
  function byPath(path, excludeWindowId) {
    var target = normalize(path);
    if (!target) return -1;
    for (var id in map) {
      var numericId = Number(id);
      if (numericId === excludeWindowId) continue;
      if (map[id] !== target) continue;
      if (liveWindow(numericId)) return numericId;
    }
    return -1;
  }

  // 取第一个 vault listener；数量不固定时不强求 ===1，避免版本差异导致永久失效
  var vaultListeners = ipcMain.listeners("vault");
  var vaultHandler = vaultListeners.length >= 1 ? vaultListeners[0] : null;
  function vaultOfWebContents(wc) {
    if (!vaultHandler) return {};
    var ev = { sender: wc };
    try { vaultHandler(ev); } catch (e) {}
    return ev.returnValue || {};
  }
  function isRootWindow(w) {
    try {
      if (w.isDestroyed()) return false;
      if (w.getParentWindow && w.getParentWindow()) return false;
      if (w.webContents && w.webContents.opener) return false;
      return true;
    } catch (e) { return false; }
  }
  function allWindows() {
    var out = [];
    BrowserWindow.getAllWindows().forEach(function (w) {
      if (!isRootWindow(w)) return;
      try {
        var v = vaultOfWebContents(w.webContents);
        out.push({
          id: w.id,
          wcId: w.webContents.id,
          ownPath: map[String(w.id)] || "",
          obsidianPath: (v && v.path) ? v.path : ""
        });
      } catch (e) {}
    });
    return out;
  }
  function findShowing(targetPath, excludeWcId) {
    var target = normalize(targetPath);
    var wins = allWindows();
    for (var i = 0; i < wins.length; i++) {
      var w = wins[i];
      if (w.wcId === excludeWcId) continue;
      if (w.obsidianPath && normalize(w.obsidianPath) === target) return w.id;
    }
    return -1;
  }

  return {
    register: register,
    byPath: byPath,
    findShowing: findShowing,
    windows: allWindows
  };
})()`;

/**
 * 取得主进程 helper。结果（含失败时的 null）会缓存，避免每次切换都重新跑主进程代码。
 */
export function getMainWindowBridge(remote: RemoteLike): MainWindowBridge | null {
  try {
    const vm = (remote as unknown as { require(id: string): unknown }).require("vm") as {
      runInThisContext(code: string): unknown;
    };
    const helper = vm.runInThisContext(MAIN_CODE) as MainWindowBridge | null;
    if (
      helper &&
      typeof helper.register === "function" &&
      typeof helper.findByPath === "function" &&
      typeof helper.findShowing === "function" &&
      typeof helper.windows === "function"
    ) {
      return helper;
    }
  } catch {
    /* 无 vm / 内部结构不符 */
  }
  return null;
}
