/**
 * 拖拽：全部接管为系统级拖拽，落点再决定动作。
 *
 * 为什么要接管：浏览器自己的拖拽只带 text/plain 路径，系统不认，所以文件拖不出
 * Obsidian。接管后必须由 Electron 主进程发起原生拖拽（webContents.startDrag）——
 * 这一步只能发生在 dragstart 那一瞬间，之后无法中途「改成系统拖拽」。
 *
 * 接管之后窗口内的落点事件照样会回来（系统把文件拖回本窗口时 Chromium 会派发
 * dragover / drop，dataTransfer 里带着文件），因此落点行为自己实现：
 * - 落在编辑器 → 在光标处插入指向该文件的链接（图片等附件用嵌入语法）
 * - 落在文件列表的文件夹上 → 把文件移动过去（同名自动加序号）
 * - 落在其它地方 → 不再处理，交给系统（拖出窗口时走这一支）
 */
import type { App, TFile } from "obsidian";
import { getNodeRequire } from "../../core/node";
import { folderOfVaultPath, fileNameOf } from "./paths";
import { uniqueVaultPath } from "./transfer";

/** 拖拽时跟随鼠标的小图标（1×1 透明 PNG，系统会显示文件自身的图标） */
const DRAG_ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** 两次原生拖拽之间的最小间隔：避免拖拽还没结束时重复启动导致卡住 */
const DRAG_COOLDOWN_MS = 400;
/** 一次拖拽的有效期：超过就认为已经结束，避免落点判断串到下一次 */
const DRAG_TTL_MS = 15000;

/** 正在拖拽的源文件 */
interface ActiveDrag {
  /** Vault 相对路径 */
  vaultPath: string;
  at: number;
}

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

/** 在编辑器光标处插入指向该文件的链接 */
function insertLink(app: App, vaultPath: string): void {
  const editor = app.workspace.activeEditor?.editor;
  if (!editor) return;

  const file = app.vault.getAbstractFileByPath(vaultPath);
  if (!file) return;

  const source = app.workspace.getActiveFile();
  let text = `[[${vaultPath}]]`;
  try {
    text = app.fileManager.generateMarkdownLink(file as TFile, source?.path ?? "");
  } catch {
    /* 生成失败时用最朴素的链接 */
  }

  editor.replaceSelection(text);
  editor.focus();
}

/** 拖到文件列表的文件夹上：移动文件（同名自动加序号） */
async function moveIntoFolder(app: App, vaultPath: string, folder: string): Promise<void> {
  if (folderOfVaultPath(vaultPath) === folder) return;

  const file = app.vault.getAbstractFileByPath(vaultPath);
  if (!file) return;

  const destination = uniqueVaultPath(app, folder, fileNameOf(vaultPath));
  await app.fileManager.renameFile(file, destination);
}

/**
 * 安装拖拽接管：返回卸载函数。
 * 文件列表里的文件拖动一律走系统拖拽，窗口内落点由 drop 处理函数决定行为。
 */
export function installDragOut(app: App): () => void {
  let lastDragAt = 0;
  let active: ActiveDrag | null = null;

  const isActive = (): boolean => Boolean(active && Date.now() - active.at < DRAG_TTL_MS);
  const finish = (): void => {
    lastDragAt = Date.now();
    active = null;
  };

  const onDragStart = (event: DragEvent): void => {
    if (event.defaultPrevented) return;
    if (Date.now() - lastDragAt < DRAG_COOLDOWN_MS) return;

    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const title = target.closest<HTMLElement>(".nav-file-title");
    const path = title?.getAttribute("data-path");
    if (!path) return;

    const file = app.vault.getAbstractFileByPath(path);
    // 只要真实文件，文件夹维持 Obsidian 原本的行为
    if (!file || Array.isArray((file as { children?: unknown }).children)) return;

    const absolute = absoluteVaultPath(app, file.path);
    if (!absolute) return;

    lastDragAt = Date.now();
    // 只有真的发起了系统拖拽才进入「接管」状态：发起失败时保持 Obsidian 原行为
    if (!startNativeDrag(absolute, DRAG_ICON)) return;
    active = { vaultPath: file.path, at: Date.now() };
    // 放弃浏览器自己的拖拽，改由系统接管
    event.preventDefault();
  };

  /**
   * 系统拖拽在窗口上方时，只有 preventDefault 才允许落下。
   * 只处理我们自己发起的那一次（active 非空），不影响从系统拖进 Vault 的拖拽。
   */
  const onDragOver = (event: DragEvent): void => {
    if (!isActive()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  /** 落点在窗口内：按落点决定动作；落在窗口外不会走到这里（由系统处理） */
  const onDrop = (event: DragEvent): void => {
    if (!isActive() || !active) return;

    const source = active.vaultPath;
    finish();

    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    // 1. 编辑器：插入链接
    if (target.closest(".cm-editor, .markdown-source-view, .markdown-preview-view")) {
      event.preventDefault();
      event.stopPropagation();
      insertLink(app, source);
      return;
    }

    // 2. 文件列表的文件夹：移动过去
    const folderPath = target.closest<HTMLElement>(".nav-folder-title")?.getAttribute("data-path");
    if (folderPath) {
      event.preventDefault();
      event.stopPropagation();
      void moveIntoFolder(app, source, folderPath);
      return;
    }

    // 3. 其它落点：不拦，避免和 Obsidian 自己的拖放逻辑打架
  };

  document.addEventListener("dragstart", onDragStart, true);
  document.addEventListener("dragover", onDragOver, true);
  document.addEventListener("drop", onDrop, true);
  document.addEventListener("dragend", finish, true);
  // 拖到别的程序后窗口失焦：立刻结束「接管」状态，
  // 否则 15 秒内从资源管理器往 Vault 里拖文件会被误当成自己的拖拽
  window.addEventListener("blur", finish);

  return () => {
    document.removeEventListener("dragstart", onDragStart, true);
    document.removeEventListener("dragover", onDragOver, true);
    document.removeEventListener("drop", onDrop, true);
    document.removeEventListener("dragend", finish, true);
    window.removeEventListener("blur", finish);
  };
}
