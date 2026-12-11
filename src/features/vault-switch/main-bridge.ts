/**
 * 主进程窗口定位桥：按 vault id 定位「显示目标仓库的窗口」。
 *
 * 为什么用 id 而不是路径字符串（v1.40.31 修复重启后完全不切换）：
 *  - Obsidian 的 vault handler 对每个 webContents 返回的 path，与仓库切换菜单传来的
 *    targetPath，斜杠/大小写/规范化来源可能不同，重启后窗口是「恢复」的更容易对不上；
 *  - 正确做法（Same Window 插件验证过）：先从 vault-list 注册表按路径找到 vault id，
 *    再比较每个窗口 webContents 的 vault id——id 是 Obsidian 内部稳定标识。
 *
 * 自维护表（窗口 id → 仓库路径）作为第二来源保留，读取时用 fromId 校验存活。
 * 不改 Obsidian 的 IPC listener、不改 vault registry；内部结构不符预期返回 null。
 */
import type { RemoteLike } from "./types";

/** 主进程 helper 暴露的能力 */
export interface MainWindowBridge {
  /** 登记本窗口显示的仓库（每个窗口实例 install 时调用） */
  register(windowId: number, path: string): void;
  /** 从自维护表按仓库路径找窗口 id；找不到或已销毁返回 -1 */
  findByPath(path: string, excludeWindowId: number): number;
  /** Obsidian vault 注册表 JSON（key = vault id） */
  vaultsJson(): string;
  /** 按 vault id 找正在显示它的窗口 id（排除 excludeWcId 的 webContents）；找不到 -1 */
  findShowingById(vaultId: string, excludeWcId: number): number;
  /** 问某窗口 webContents 显示的仓库路径（比 adapter.basePath 可靠） */
  pathForWc(wcId: number): string;
  /** 列出所有根窗口，调试用 */
  windows(): Array<{ id: number; wcId: number; vaultId: string; ownPath: string; obsidianPath: string }>;
}

/**
 * 在 Obsidian 主进程执行的代码。用 IIFE 返回 helper 对象。
 * 幂等：globalThis 上的表只建一次，多次 runInThisContext 共享同一份。
 */
export const MAIN_CODE = String.raw`(function () {
  // vm.runInThisContext 在主进程执行，那里没有裸 require；
  // 必须走 process.mainModule.require（Same Window 插件验证过的写法）。
  var req = (typeof process !== "undefined" && process.mainModule && process.mainModule.require)
    ? process.mainModule.require.bind(process.mainModule)
    : null;
  if (!req) return null;
  var electron = null;
  try { electron = req("electron"); } catch (e) {}
  var ipcMain = (electron && electron.ipcMain);
  var BrowserWindow = (electron && electron.BrowserWindow);
  if (!ipcMain || !BrowserWindow) return null;

  var vaultListeners = ipcMain.listeners("vault");
  var listListeners = ipcMain.listeners("vault-list");
  if (vaultListeners.length < 1 || listListeners.length < 1) return null;
  var vaultHandler = vaultListeners[0];
  var listHandler = listListeners[0];

  function normalize(p) {
    return String(p || "").replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  }
  function vaultOfWebContents(wc) {
    var ev = { sender: wc };
    try { vaultHandler(ev); } catch (e) {}
    return ev.returnValue || {};
  }
  function vaults() {
    var ev = {};
    try { listHandler(ev); } catch (e) {}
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
  function liveWindow(id) {
    try {
      var w = BrowserWindow.fromId(id);
      if (w && !w.isDestroyed()) return w;
    } catch (e) {}
    return null;
  }

  // 自维护表（第二来源）
  var KEY = "__obpluginVaultWindowsV2";
  var g = globalThis;
  if (!g[KEY]) g[KEY] = {};
  var map = g[KEY];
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

  function allWindows() {
    var out = [];
    BrowserWindow.getAllWindows().forEach(function (w) {
      if (!isRootWindow(w)) return;
      try {
        var v = vaultOfWebContents(w.webContents);
        out.push({
          id: w.id,
          wcId: w.webContents.id,
          vaultId: (v && v.id) ? v.id : "",
          ownPath: map[String(w.id)] || "",
          obsidianPath: (v && v.path) ? v.path : ""
        });
      } catch (e) {}
    });
    return out;
  }
  function findShowingById(vaultId, excludeWcId) {
    var wins = allWindows();
    for (var i = 0; i < wins.length; i++) {
      var w = wins[i];
      if (w.wcId === excludeWcId) continue;
      if (w.vaultId && w.vaultId === vaultId) return w.id;
    }
    return -1;
  }
  function pathForWc(wcId) {
    var electronWc = (electron && electron.webContents) ? electron.webContents.fromId(wcId) : null;
    if (!electronWc) return "";
    var v = vaultOfWebContents(electronWc);
    return (v && v.path) ? v.path : "";
  }

  return {
    register: register,
    byPath: byPath,
    vaultsJson: function () { return JSON.stringify(vaults()); },
    findShowingById: findShowingById,
    pathForWc: pathForWc,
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
      typeof helper.vaultsJson === "function" &&
      typeof helper.findShowingById === "function" &&
      typeof helper.pathForWc === "function" &&
      typeof helper.windows === "function"
    ) {
      return helper;
    }
  } catch {
    /* 无 vm / 内部结构不符 */
  }
  return null;
}
