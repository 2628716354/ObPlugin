/**
 * 把 Vault 文件拖出 Obsidian 窗口（拖到资源管理器 / 聊天窗口 / 其他程序）。
 *
 * 浏览器自己的拖拽只带 text/plain 路径，系统不认；必须让 Electron 主进程发起
 * 原生拖拽（webContents.startDrag）。这里在 dragstart 时截住文件列表里的条目，
 * 用 Vault 在磁盘上的真实路径启动原生拖拽。
 *
 * 代价：Obsidian 自带的「拖笔记到编辑器插入链接」会被原生拖拽取代 ——
 * 该功能可以在设置面板的「文件操作」卡片里整体停用。
 */
import type { App } from "obsidian";
import { getNodeRequire } from "../../core/node";

/** 拖拽时跟随鼠标的小图标（1×1 透明 PNG，系统会显示文件自身的图标） */
const DRAG_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** 取 Electron 的 webContents（新旧两种 remote 入口都试） */
function currentWebContents(): any | null {
  const req = getNodeRequire();
  if (!req) return null;

  try {
    const remote = req("@electron/remote");
    if (remote?.getCurrentWebContents) return remote.getCurrentWebContents();
  } catch {
    /* 继续尝试旧入口 */
  }

  try {
    const electron = req("electron");
    if (electron?.remote?.getCurrentWebContents) return electron.remote.getCurrentWebContents();
  } catch {
    /* 两种方式都不可用 */
  }

  return null;
}

/** Vault 相对路径 → 磁盘绝对路径（移动端 / 非文件系统适配器返回 null） */
export function absoluteVaultPath(app: App, vaultPath: string): string | null {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : null;
  if (!base) return null;

  const req = getNodeRequire();
  if (!req) return null;
  try {
    return req("path").join(base, vaultPath);
  } catch {
    return null;
  }
}

/** 发起系统级拖拽；返回是否成功 */
function startNativeDrag(file: string, icon: string): boolean {
  const req = getNodeRequire();
  if (!req) return false;

  const contents = currentWebContents();
  if (!contents || typeof contents.startDrag !== "function") return false;

  try {
    const { nativeImage } = req("electron");
    const image = nativeImage?.createFromDataURL?.(icon);
    if (!image) return false;
    contents.startDrag({ file, icon: image });
    return true;
  } catch {
    return false;
  }
}

/**
 * 安装拖拽外发：返回卸载函数。
 * 只在文件列表的条目上生效，文件夹与其它区域维持 Obsidian 原本的行为。
 */
export function installDragOut(app: App): () => void {
  const onDragStart = (event: DragEvent): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const title = target.closest<HTMLElement>(".nav-file-title");
    const path = title?.getAttribute("data-path");
    if (!path) return;

    const file = app.vault.getAbstractFileByPath(path);
    // 只要真实文件，文件夹不接管
    if (!file || Array.isArray((file as { children?: unknown }).children)) return;

    const absolute = absoluteVaultPath(app, file.path);
    if (!absolute) return;

    if (startNativeDrag(absolute, DRAG_ICON)) {
      // 让浏览器放弃自己的拖拽，改由系统接管
      event.preventDefault();
    }
  };

  document.addEventListener("dragstart", onDragStart, true);
  return () => document.removeEventListener("dragstart", onDragStart, true);
}
