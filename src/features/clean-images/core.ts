/**
 * 「清理未引用附件」的纯逻辑：扩展名判定、排除目录匹配、引用集合汇总与差集。
 *
 * 这里完全不碰 obsidian / DOM，方便单测。删除动作、提示与弹窗都在 index.ts。
 */

/** 图片扩展名（与常见 Obsidian 用法一致，全部小写、不带点） */
export const IMAGE_EXTENSIONS = ["jpg", "jpeg", "png", "gif", "svg", "bmp", "webp"] as const;

/** 设置卡片里展示用的扩展名文案 */
export const IMAGE_EXTENSION_TEXT = IMAGE_EXTENSIONS.join(" / ");

/** 删除去向：Obsidian 回收站 / 系统回收站 / 永久删除 */
export type DeleteOption = "obsidian-trash" | "system-trash" | "permanent";

/** 清理范围：只图片，或除 Markdown 之外的全部附件 */
export type CleanKind = "image" | "attachment";

/** 待判定的文件：只需要路径和体积（字节） */
export interface CandidateFile {
  path: string;
  size: number;
}

export interface UnusedOptions {
  kind: CleanKind;
  /** 被任何笔记引用到的目标路径（`metadataCache.resolvedLinks` 的键汇总） */
  referenced: ReadonlySet<string>;
  /** 已规整的排除目录（Vault 内相对路径，不带首尾斜杠） */
  excludedFolders?: readonly string[];
  /** 排除目录时是否连子目录一起排除 */
  includeSubfolders?: boolean;
}

/** 取小写扩展名（不带点）；没有扩展名或只有点开头（如 `.gitignore`）返回空串 */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** 是否是图片 */
export function isImagePath(path: string): boolean {
  return (IMAGE_EXTENSIONS as readonly string[]).includes(extensionOf(path));
}

/**
 * 是否是附件：除 Markdown 笔记以外的文件。
 * canvas / base / excalidraw 的 `.excalidraw.md` 等照样参与判定 ——
 * 只要还被双链或嵌入引用就不会进未引用列表。
 */
export function isAttachmentPath(path: string): boolean {
  const extension = extensionOf(path);
  return extension !== "" && extension !== "md" && extension !== "markdown";
}

/** 排除目录规整：统一斜杠、去掉首尾斜杠与多余空白 */
export function normalizeFolder(value: string): string {
  return value
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/** 解析设置里的排除目录：逗号（中英文）、分号或换行分隔，去空去重 */
export function parseExcludedFolders(text: string): string[] {
  const folders = new Set<string>();
  for (const part of text.split(/[,，;；\n\r]+/)) {
    const folder = normalizeFolder(part);
    if (folder) folders.add(folder);
  }
  return [...folders];
}

/** 文件所在目录（根目录文件返回空串） */
function directoryOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

/**
 * 路径是否落在排除目录里。
 * 不勾「含子目录」时只排除该目录下的直接文件；勾上后连同子目录一起排除。
 * 比较不区分大小写（Windows / macOS 上路径本来就大小写不敏感，写错大小写过排除等于白写）。
 */
export function isExcluded(
  path: string,
  folders: readonly string[],
  includeSubfolders: boolean,
): boolean {
  const target = path.toLowerCase();
  const dir = directoryOf(target);
  return folders.some((folder) => {
    const base = folder.toLowerCase();
    if (!includeSubfolders) return dir === base;
    return target === base || target.startsWith(`${base}/`);
  });
}

/** 汇总所有被引用到的目标路径：resolvedLinks 是 `源文件 → { 目标路径: 链接次数 }` */
export function collectReferencedPaths(
  resolvedLinks: Record<string, Record<string, number>>,
): Set<string> {
  const referenced = new Set<string>();
  for (const targets of Object.values(resolvedLinks ?? {})) {
    if (!targets) continue;
    for (const target of Object.keys(targets)) referenced.add(target);
  }
  return referenced;
}

/** 差集：范围内的文件里，既没被引用、又不在排除目录里的那些 */
export function computeUnused(
  files: readonly CandidateFile[],
  options: UnusedOptions,
): CandidateFile[] {
  const folders = options.excludedFolders ?? [];
  const includeSubfolders = options.includeSubfolders === true;
  return files.filter((file) => {
    const inScope =
      options.kind === "image" ? isImagePath(file.path) : isAttachmentPath(file.path);
    if (!inScope) return false;
    if (options.referenced.has(file.path)) return false;
    if (folders.length > 0 && isExcluded(file.path, folders, includeSubfolders)) return false;
    return true;
  });
}

/** 删除去向的合法值校验：认不出的值回落到 Obsidian 回收站（最不容易误伤） */
export function normalizeDeleteOption(value: unknown): DeleteOption {
  return value === "system-trash" || value === "permanent" ? value : "obsidian-trash";
}

/** 体积文案：按 1024 进制，保留一位小数 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}
