/**
 * Wiki 路径工具：统一 Vault 相对路径、校验页面归属、生成文件名。
 * 纯函数，Vault 读写由调用方负责。
 */
import { formatMonth } from "../../../core/time";
import { unifySlashes } from "../../../core/paths";

/** wiki 根目录下的固定子目录 */
export const WIKI_DIRS = {
  raw: "raw",
  wiki: "wiki",
  drafts: "drafts",
  legacy: "legacy",
} as const;

export type WikiDirKey = keyof typeof WIKI_DIRS;

export const WIKI_INDEX_FILE = "index.md";
export const WIKI_TAGS_FILE = "tags.md";
export const WIKI_LOG_FILE = "log.md";
export const WIKI_TODO_FILE = "todo.md";

/** 统一斜杠、去掉首尾斜杠、折叠重复斜杠 */
export function normalizeVaultPath(input: string): string {
  return unifySlashes(input)
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/");
}

export function joinVaultPath(...parts: string[]): string {
  return normalizeVaultPath(parts.filter((part) => part && part.trim()).join("/"));
}

/** path 是否位于 root 下（root 为空表示整个 Vault） */
export function isUnder(root: string, path: string): boolean {
  // normalizeVaultPath 会保留 .. 段，字符串前缀判断会把 "wiki/../../x" 误认为在 wiki 下
  if (hasParentSegment(path)) return false;
  const base = normalizeVaultPath(root);
  const target = normalizeVaultPath(path);
  if (!base) return true;
  return target === base || target.startsWith(`${base}/`);
}

/** 检测路径是否含 `..` 段（越界） */
export function hasParentSegment(path: string): boolean {
  return normalizeRawSegments(path).some((segment) => segment === "..");
}

function normalizeRawSegments(path: string): string[] {
  return path.replace(/\\/g, "/").split("/");
}

export function wikiDir(root: string, key: WikiDirKey): string {
  return joinVaultPath(root, WIKI_DIRS[key]);
}

export function wikiFile(root: string, file: string): string {
  return joinVaultPath(root, file);
}

/** 页面路径是否合法：位于 `<root>/wiki` 下且以 .md 结尾 */
export function isWikiPage(root: string, path: string): boolean {
  const normalized = normalizeVaultPath(path);
  if (!normalized.toLowerCase().endsWith(".md")) return false;
  if (hasParentSegment(path)) return false;
  return isUnder(wikiDir(root, "wiki"), normalized);
}

/**
 * 把 AI 返回的页面路径规整为 `<root>/wiki/...md`。
 * - 缺 `.md` 自动补；
 * - 相对路径自动落到 wiki 目录；
 * - 含 `..` 或无法规整时返回 null。
 */
export function normalizeWikiPagePath(root: string, raw: string): string | null {
  if (!raw || !raw.trim()) return null;
  if (hasParentSegment(raw)) return null;

  let path = normalizeVaultPath(raw);
  if (!path) return null;
  if (!path.toLowerCase().endsWith(".md")) path = `${path}.md`;

  const wikiBase = wikiDir(root, "wiki");
  if (!isUnder(wikiBase, path)) {
    // 模型可能把 wiki/ 前缀也带上；root 非空时避免拼成 wiki/wiki
    const relative = path.startsWith("wiki/") ? path.slice("wiki/".length) : path;
    path = joinVaultPath(wikiBase, relative);
  }
  return isWikiPage(root, path) ? path : null;
}

/** 由标题生成文件名：保留 CJK / 字母 / 数字，其余替换为 - */
export function slugifyTitle(title: string, fallback = "untitled"): string {
  const slug = title
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|#[\]^]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 80);
  return slug || fallback;
}

/** 从路径取页面标题（去掉目录与 .md） */
export function titleFromPath(path: string): string {
  const normalized = normalizeVaultPath(path);
  const base = normalized.split("/").pop() ?? normalized;
  return base.replace(/\.md$/i, "") || "untitled";
}

/** 处理完的素材归档路径：`<root>/legacy/YYYY-MM/<原文件名>` */
export function legacyArchivePath(root: string, sourcePath: string, at: number): string {
  const month = formatMonth(at);
  const base = normalizeVaultPath(sourcePath).split("/").pop() || "untitled.md";
  return joinVaultPath(root, WIKI_DIRS.legacy, month, base);
}

/**
 * ingest 快照需要提交 / 回滚的路径：
 * 页面目录 + 索引、标签、日志、待办。不含 raw / legacy：
 * 素材移动不进 Git（否则每次都要把整个归档目录加进提交），
 * 而是记在快照记录的 `moved` 里，回滚时直接搬回 raw。
 */
export function wikiSnapshotPaths(root: string): string[] {
  return [
    wikiDir(root, "wiki"),
    wikiFile(root, WIKI_INDEX_FILE),
    wikiFile(root, WIKI_TAGS_FILE),
    wikiFile(root, WIKI_LOG_FILE),
    wikiFile(root, WIKI_TODO_FILE),
  ];
}

/**
 * 回滚时要搬回 raw 的归档移动：legacy 里还在、raw 里还没有。
 * raw 已存在同名文件时跳过，避免覆盖用户回滚前又放进去的素材。
 */
export function selectMovesBack(
  moved: { from: string; to: string }[],
  existing: Iterable<string>,
): { from: string; to: string }[] {
  const has = new Set(existing);
  return moved.filter((item) => has.has(item.to) && !has.has(item.from));
}
