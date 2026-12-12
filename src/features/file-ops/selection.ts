/**
 * 文件列表（左侧资源管理器）的选择与焦点判断。
 *
 * Obsidian 没有公开「当前选中的文件夹」API，这里读文件列表的 DOM：
 * 选中项带 is-active，且都带 data-path —— 这套类名从很早的版本就存在，
 * 也是社区插件通用做法；取不到时一律回退到活动笔记所在目录 / Vault 根目录，不会出错。
 */
import type { App, TAbstractFile } from "obsidian";
import { folderOfVaultPath } from "./paths";

/** 文件列表容器 */
const EXPLORER_SELECTOR = ".nav-files-container";
/** 选中项（文件或文件夹） */
const SELECTED_SELECTOR = ".nav-file-title.is-active, .nav-folder-title.is-active";

/** 文件列表里选中的条目路径；没有选中返回 null */
export function explorerSelectionPath(): string | null {
  const element = document.querySelector<HTMLElement>(SELECTED_SELECTOR);
  return element?.getAttribute("data-path") ?? null;
}

/** 焦点是否在文件列表里（决定要不要拦截 Ctrl+C / Ctrl+V） */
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
 * 选中文件夹 → 该文件夹；选中文件 → 它所在目录；
 * 没选中 → 活动笔记所在目录；再不行 → Vault 根目录（空串）。
 */
export function resolveTargetFolder(app: App): string {
  const selected = explorerSelectionPath();
  if (selected) {
    const file = app.vault.getAbstractFileByPath(selected);
    if (file) return isFolder(file) ? file.path : folderOfVaultPath(file.path);
  }

  const active = app.workspace.getActiveFile();
  return active ? folderOfVaultPath(active.path) : "";
}
