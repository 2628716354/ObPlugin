/**
 * 文件列表（左侧资源管理器）的选择、焦点与「粘贴目标」判断。
 *
 * Obsidian 没有公开「当前选中的文件夹」API，DOM 里的 `.is-active` 又会一直留着上一次的
 * 选中项（点空白 / 点根目录并不会清掉它），只靠它判断会出现「明明点了根目录，文件却粘进
 * 某个子文件夹」。所以这里自己记录**最近一次点击**：
 * - 点文件夹标题 → 它就是粘贴目标
 * - 点文件标题 → 它所在目录是粘贴目标
 * - 点列表空白处 / 根目录标题 → Vault 根目录
 */
import type { App, TAbstractFile } from "obsidian";
import { folderOfVaultPath, normalizeVaultPath } from "./paths";

/** 文件列表容器 */
const EXPLORER_SELECTOR = ".nav-files-container";
/** 选中项（文件或文件夹） */
const SELECTED_SELECTOR = ".nav-file-title.is-active, .nav-folder-title.is-active";

/** 最近一次点中的条目路径（文件或文件夹），给 Ctrl+C / Ctrl+X 用 */
let lastItemPath: string | null = null;

/** 明确的粘贴目标目录（"" = Vault 根目录）；undefined = 还没在文件列表里点过 */
let explicitTarget: string | undefined;

/** 记录文件列表里的点击（由 index.ts 的 mousedown 监听调用，capture 阶段） */
export function noteExplorerPointer(target: EventTarget | null): void {
  if (!(target instanceof HTMLElement)) return;

  const folder = target.closest<HTMLElement>(".nav-folder-title");
  if (folder) {
    const path = folder.getAttribute("data-path");
    if (path === null) return;
    lastItemPath = normalizeVaultPath(path);
    // 根目录标题的 data-path 是 "/"，归一化后为空串
    explicitTarget = normalizeVaultPath(path);
    return;
  }

  const file = target.closest<HTMLElement>(".nav-file-title");
  if (file) {
    const path = file.getAttribute("data-path");
    if (path === null) return;
    lastItemPath = normalizeVaultPath(path);
    explicitTarget = folderOfVaultPath(path);
    return;
  }

  // 点在列表空白处：把粘贴目标改成「这一块所属的文件夹」（根目录的空白 = Vault 根），
  // 不要沿用上一次点的文件夹 —— 否则会出现「点在根目录附近，文件却粘进别的文件夹」
  if (target.closest(EXPLORER_SELECTOR)) {
    lastItemPath = null;
    explicitTarget = normalizeVaultPath(owningFolderPath(target) ?? "");
  }
}

/** 空白处所属的文件夹标题路径（.nav-folder > .nav-folder-title） */
function owningFolderPath(element: HTMLElement): string | null {
  const folder = element.closest(".nav-folder");
  if (!folder) return null;
  const title = folder.querySelector<HTMLElement>(":scope > .nav-folder-title");
  return title?.getAttribute("data-path") ?? null;
}

/** 文件列表里选中的条目路径；没有选中返回 null */
export function explorerSelectionPath(): string | null {
  const element = document.querySelector<HTMLElement>(SELECTED_SELECTOR);
  return element?.getAttribute("data-path") ?? null;
}

/** 当前「操作对象」（复制 / 剪切用）：优先 DOM 选中项，其次最近一次点击 */
export function currentExplorerPath(): string | null {
  return explorerSelectionPath() ?? lastItemPath;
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
 * 粘贴目标目录，优先级：
 * 1. 最近一次点击（文件夹本身 / 文件所在目录 / 空白处 = 根目录）—— 用户意图最明确
 * 2. DOM 的选中项
 * 3. 活动笔记所在目录，最后回退 Vault 根目录（空串）
 */
export function resolveTargetFolder(app: App): string {
  if (explicitTarget !== undefined) {
    if (explicitTarget === "") return "";
    const item = app.vault.getAbstractFileByPath(explicitTarget);
    if (item && isFolder(item)) return item.path;
    // 目标被删 / 改名：丢掉记录，继续往下找
    explicitTarget = undefined;
  }

  const selected = explorerSelectionPath();
  if (selected) {
    const item = app.vault.getAbstractFileByPath(selected);
    if (item) return isFolder(item) ? item.path : folderOfVaultPath(item.path);
  }

  const active = app.workspace.getActiveFile();
  return active ? folderOfVaultPath(active.path) : "";
}
