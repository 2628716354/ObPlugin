/**
 * 文件列表（左侧资源管理器）的选择、焦点与「粘贴目标」判断。
 *
 * Obsidian 没有公开「当前选中的文件夹」API；不同版本的选中样式类名也不完全一致，
 * 所以这里以**自己记录点击**为主、DOM 的 is-active 为辅：
 * 点击文件夹 → 记住它作为粘贴目标；点击文件 → 记住它的父目录。
 */
import type { App, TAbstractFile } from "obsidian";
import { folderOfVaultPath } from "./paths";

/** 文件列表容器 */
const EXPLORER_SELECTOR = ".nav-files-container";
/** 选中项（文件或文件夹） */
const SELECTED_SELECTOR = ".nav-file-title.is-active, .nav-folder-title.is-active";

/** 最近一次点击（或选中）的路径 */
let lastPointerPath: string | null = null;

/** 记录文件列表里的点击（由 index.ts 的 mousedown 监听调用，capture 阶段） */
export function noteExplorerPointer(target: EventTarget | null): void {
  if (!(target instanceof HTMLElement)) return;

  const folder = target.closest<HTMLElement>(".nav-folder-title");
  if (folder) {
    const path = folder.getAttribute("data-path");
    if (path !== null) lastPointerPath = path;
    return;
  }

  const file = target.closest<HTMLElement>(".nav-file-title");
  if (file) {
    const path = file.getAttribute("data-path");
    if (path !== null) lastPointerPath = path;
  }
}

/** 文件列表里选中的条目路径；没有选中返回 null */
export function explorerSelectionPath(): string | null {
  const element = document.querySelector<HTMLElement>(SELECTED_SELECTOR);
  return element?.getAttribute("data-path") ?? null;
}

/** 当前「操作对象」：优先 DOM 选中项，其次最近一次点击 */
export function currentExplorerPath(): string | null {
  return explorerSelectionPath() ?? lastPointerPath;
}

/** 焦点是否在文件列表里 */
export function isExplorerFocused(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  return Boolean(active.closest(EXPLORER_SELECTOR));
}

function isFolder(file: TAbstractFile): boolean {
  return Array.isArray((file as { children?: unknown }).children);
}

/**
 * 粘贴目标目录：
 * 最近点的文件夹 → 它本身；最近点的文件 → 它所在目录；
 * DOM 选中项同理；都没有时用活动笔记所在目录，最后回退 Vault 根目录（空串）。
 */
export function resolveTargetFolder(app: App): string {
  const directoryFor = (path: string): string | null => {
    const item = app.vault.getAbstractFileByPath(path);
    if (!item) return null;
    return isFolder(item) ? item.path : folderOfVaultPath(item.path);
  };

  // 1. 最近一次点击（用户「先点文件夹再粘贴」的主路径）
  if (lastPointerPath) {
    const folder = directoryFor(lastPointerPath);
    if (folder !== null) return folder;
    // 记录已失效（文件被删 / 改名），清掉继续往下找
    lastPointerPath = null;
  }

  // 2. DOM 的选中项
  const selected = explorerSelectionPath();
  if (selected) {
    const folder = directoryFor(selected);
    if (folder !== null) return folder;
  }

  // 3. 活动笔记所在目录 / Vault 根目录
  const active = app.workspace.getActiveFile();
  return active ? folderOfVaultPath(active.path) : "";
}
