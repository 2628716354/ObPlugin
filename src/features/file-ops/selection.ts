/**
 * 文件列表（左侧资源管理器）的选择、焦点与「粘贴目标」判断。
 *
 * Obsidian 没有公开「当前选中的文件夹」API，DOM 里的 `.is-active` 又会一直留着上一次的
 * 选中项（点空白 / 点根目录并不会清掉它），只靠它判断会出现「明明点了根目录，文件却粘进
 * 某个子文件夹」。所以这里自己记录**最近一次点击**：
 * - 点文件夹标题 → 它就是粘贴目标
 * - 点文件标题 → 它所在目录是粘贴目标
 * - 点根目录标题 / 列表空白处 / 侧栏标题栏 → Vault 根目录
 */
import type { App, TAbstractFile } from "obsidian";
import { folderOfVaultPath, normalizeVaultPath } from "./paths";

/** 文件列表容器 */
const EXPLORER_SELECTOR = ".nav-files-container";
/** 整个文件列表面板（含顶部标题栏，点这里也视为「根目录」） */
const EXPLORER_LEAF = '.workspace-leaf-content[data-type="file-explorer"]';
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
    const raw = folder.getAttribute("data-path");
    if (raw === null) return;
    // 根目录标题的 data-path 是 "/"，归一化后为空串
    const path = normalizeVaultPath(raw);
    lastItemPath = path || null;
    explicitTarget = path;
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

  // 点在列表空白 / 侧栏标题栏：把粘贴目标改成「这一块所属的文件夹」（根目录 = Vault 根），
  // 不要沿用上一次点的文件夹 —— 否则会出现「点在根目录附近，文件却粘进别的文件夹」
  if (target.closest(EXPLORER_SELECTOR) || target.closest(EXPLORER_LEAF)) {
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

/** 当前「操作对象」（复制 / 剪切用）：优先最近一次点击，其次 DOM 选中项 */
export function currentExplorerPath(): string | null {
  return lastItemPath ?? explorerSelectionPath();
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
 * 粘贴目标目录，只有两级：
 * 1. 最近一次点击决定的目录（文件夹本身 / 文件所在目录 / 空白处 = 它所属的文件夹）
 * 2. 从没在文件列表里点过 → Vault 根目录
 *
 * 这里**不再读 DOM 的 `.is-active`，也不再回退活动笔记所在目录**：`.is-active`
 * 会一直留在上一次点过的条目上（点标题栏 / 空白 / 根目录都不会清掉它），拿它当
 * 目标就会出现「我想粘到根目录，结果进了某个文件夹」；活动笔记的目录对用户不可见，
 * 同样会让人以为是乱粘。宁可默认根目录，也不要猜。
 */
export function resolveTargetFolder(app: App): string {
  if (explicitTarget !== undefined) {
    if (explicitTarget === "") return "";
    const item = app.vault.getAbstractFileByPath(explicitTarget);
    if (item && isFolder(item)) return item.path;
    // 目标被删 / 改名：丢掉记录，回退根目录
    explicitTarget = undefined;
  }
  return "";
}
