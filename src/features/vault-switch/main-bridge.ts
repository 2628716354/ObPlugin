/**
 * 主进程窗口定位桥：直接询问 Obsidian「每个窗口当前显示的是哪个仓库」。
 *
 * 为什么不用自维护的「窗口 id → 路径」映射：
 *  - 来回切换后被隐藏的仓库窗口不会出现在 before/after 差异里（不是新窗口）；
 *  - Obsidian 对隐藏窗口只 focus、不保证 getFocusedWindow() 能立刻反映；
 *  - 自维护表在窗口被 Obsidian 关闭后会残留失效 id。
 *
 * 这里参考 jonasflint/same-window-vault-switcher 的做法：在主进程读 Obsidian
 * 自己的 vault / vault-list IPC handler，逐个 webContents 问它显示的仓库路径，
 * 从而可靠地定位「显示目标仓库的那个窗口」（哪怕它是隐藏的）。
 *
 * 只读、不 hook、不改 vault registry；内部结构不符预期时返回 null，由调用方降级。
 */
import type { RemoteLike } from "./types";

/** 主进程 helper 暴露的能力 */
export interface MainWindowBridge {
  /** 找显示目标路径的窗口 id；找不到返回 -1。excludeWcId 用于排除当前窗口 */
  findShowing(targetPath: string, excludeWcId: number): number;
  /** 列出所有根窗口及其显示的仓库路径（调试/兜底） */
  windows(): Array<{ id: number; wcId: number; path: string }>;
}

/**
 * 在 Obsidian 主进程执行的代码。用 IIFE 返回 helper 对象。
 * 只保存并「手动调用」Obsidian 的 IPC handler，不替换它们，因此无副作用。
 */
const MAIN_CODE = String.raw`(function () {
  var electron = null;
  try { electron = require("electron"); } catch (e) {}
  var ipcMain = (electron && electron.ipcMain);
  var BrowserWindow = (electron && electron.BrowserWindow);
  if (!ipcMain && typeof globalThis !== "undefined" && globalThis.ipcMain) ipcMain = globalThis.ipcMain;
  if (!BrowserWindow && typeof globalThis !== "undefined" && globalThis.BrowserWindow) BrowserWindow = globalThis.BrowserWindow;
  if (!ipcMain || !BrowserWindow) return null;

  var vaultListeners = ipcMain.listeners("vault");
  var listListeners = ipcMain.listeners("vault-list");
  if (vaultListeners.length !== 1 || listListeners.length < 1) return null;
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
        out.push({ id: w.id, wcId: w.webContents.id, path: (v && v.path) ? v.path : "" });
      } catch (e) {}
    });
    return out;
  }

  return {
    findShowing: function (targetPath, excludeWcId) {
      var target = normalize(targetPath);
      var wins = allWindows();
      for (var i = 0; i < wins.length; i++) {
        var w = wins[i];
        if (w.wcId === excludeWcId) continue;
        if (w.path && normalize(w.path) === target) return w.id;
      }
      return -1;
    },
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
