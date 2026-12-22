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
 * 页面 / 目录名里的 Obsidian 链接危险字符改写：
 * `#` 会被 wikilink 当成标题分隔符（`[[C#笔记]]` → 页面 C 的标题「笔记」），
 * 统一改成 `Sharp`（`C#` → `CSharp`）；`| ^ [ ]` 与 Windows 非法字符改写为 `-`。
 */
export function sanitizeWikiPathSegment(segment: string): string {
  const cleaned = segment
    .replace(/#/g, "Sharp")
    .replace(/[\\/:*?"<>|^\[\]\r\n\t]/g, "-")
    .trim()
    .replace(/[. ]+$/g, "");
  return cleaned || "untitled";
}

/** 路径是否含会被 Obsidian 链接语法吃掉的字符（用于 lint 发现旧页面） */
export function hasUnsafeWikiPathChars(path: string): boolean {
  return /[#|^\[\]]/.test(path);
}

/** 把 `<root>/wiki` 下的页面路径按改名规则清洗；不在 wiki 下返回 null */
export function sanitizeWikiPagePath(root: string, path: string): string | null {
  const wikiBase = wikiDir(root, "wiki");
  if (!isUnder(wikiBase, path)) return null;
  const normalized = normalizeVaultPath(path);
  if (!normalized) return null;
  const relative = normalized.slice(wikiBase.length).replace(/^\/+/, "");
  if (!relative) return null;
  const safe = relative.split("/").map(sanitizeWikiPathSegment).join("/");
  return joinVaultPath(wikiBase, safe);
}

/**
 * 把 AI 返回的页面路径规整为 `<root>/wiki/...md`。
 * - 缺 `.md` 自动补；
 * - 相对路径自动落到 wiki 目录；
 * - 文件名中的 `#` 等危险字符清洗掉（`#` → `Sharp`）；
 * - 含 `..` 或无法规整时返回 null。
 */
export function normalizeWikiPagePath(root: string, raw: string): string | null {
  if (!raw || !raw.trim()) return null;
  if (hasParentSegment(raw)) return null;

  let path = normalizeVaultPath(raw);
  if (!path) return null;
  if (!path.toLowerCase().endsWith(".md")) path = `${path}.md`;

  const wikiBase = wikiDir(root, "wiki");
  let relative: string;
  if (isUnder(wikiBase, path)) {
    relative = path.slice(wikiBase.length).replace(/^\/+/, "");
  } else if (path.startsWith("wiki/")) {
    // 模型可能把 wiki/ 前缀也带上；root 非空时避免拼成 wiki/wiki
    relative = path.slice("wiki/".length);
  } else {
    relative = path;
  }
  const safe = relative
    .split("/")
    .filter(Boolean)
    .map(sanitizeWikiPathSegment)
    .join("/");
  const normalized = joinVaultPath(wikiBase, safe);
  return isWikiPage(root, normalized) ? normalized : null;
}

/** 由标题生成文件名：保留 CJK / 字母 / 数字，`#` 转 Sharp，其余危险字符替换为 - */
export function slugifyTitle(title: string, fallback = "untitled"): string {
  const slug = title
    .normalize("NFKC")
    .replace(/#/g, "Sharp")
    .replace(/[\\/:*?"<>|^\[\]\r\n\t]/g, "-")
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

/**
 * 页面改名后把正文 wikilink 目标里的旧名字换掉（别名 / 标题锚点保持原样）。
 *
 * 只改 `[[...]]` / `![[...]]` 的 `|` 之前的目标部分；`#` 作为标题锚点若出现在
 * 旧文件名之后会随旧名字一起保留（如 `[[C#笔记#小节]]` → `[[CSharp笔记#小节]]`）。
 */
export function rewriteWikiLinks(
  content: string,
  replacements: { from: string; to: string }[],
): string {
  const pairs = replacements
    .filter((item) => item.from && item.to && item.from !== item.to)
    .toSorted((a, b) => b.from.length - a.from.length);
  if (pairs.length === 0 || !content.includes("[[")) return content;

  return content.replace(/(!?\[\[)([^\]\n]+)(\]\])/g, (whole, open, inner, close) => {
    const pipe = inner.indexOf("|");
    const target = pipe >= 0 ? inner.slice(0, pipe) : inner;
    const tail = pipe >= 0 ? inner.slice(pipe) : "";
    let next = target;
    for (const pair of pairs) {
      if (next.includes(pair.from)) next = next.split(pair.from).join(pair.to);
    }
    return next === target ? whole : `${open}${next}${tail}${close}`;
  });
}

/**
 * 由旧页面路径 → 新页面路径推导需要在 wikilink 目标里替换的字符串对。
 *
 * 覆盖常见写法：完整 Vault 路径（含 root/wiki 前缀）、相对 wiki 目录的路径、
 * 纯文件名（`[[C#笔记|标题]]`），以及带 `.md` 后缀的链接。
 */
export function wikiRenameLinkPairs(
  root: string,
  oldPath: string,
  newPath: string,
): { from: string; to: string }[] {
  const wikiBase = wikiDir(root, "wiki");
  const oldFull = normalizeVaultPath(oldPath);
  const newFull = normalizeVaultPath(newPath);
  const oldNoExt = oldFull.replace(/\.md$/i, "");
  const newNoExt = newFull.replace(/\.md$/i, "");
  const oldBase = titleFromPath(oldNoExt);
  const newBase = titleFromPath(newNoExt);
  if (oldBase === newBase && oldNoExt === newNoExt) return [];

  const newRel = newNoExt.startsWith(`${wikiBase}/`)
    ? newNoExt.slice(wikiBase.length + 1)
    : newNoExt;
  const pairs: { from: string; to: string }[] = [];
  if (oldBase !== newBase) pairs.push({ from: oldBase, to: newBase });

  const oldRelCandidates = new Set<string>();
  if (oldNoExt.startsWith(`${wikiBase}/`)) {
    oldRelCandidates.add(oldNoExt.slice(wikiBase.length + 1));
  } else if (oldNoExt.startsWith("wiki/")) {
    oldRelCandidates.add(oldNoExt.slice("wiki/".length));
  } else if (oldNoExt.includes("/")) {
    oldRelCandidates.add(oldNoExt);
  }
  for (const rel of oldRelCandidates) {
    if (rel && rel !== oldBase && rel !== newRel) pairs.push({ from: rel, to: newRel });
  }
  if (oldNoExt.startsWith(`${wikiBase}/`) && oldNoExt !== newNoExt) {
    pairs.push({ from: oldNoExt, to: newNoExt });
  }
  return pairs;
}

/** wikilink 目标匹配键：完整路径、去 .md、纯文件名，统一小写 */
export function linkLookupKeys(path: string): string[] {
  const normalized = normalizeVaultPath(path).toLowerCase();
  const withoutExt = normalized.replace(/\.md$/, "");
  const base = withoutExt.split("/").pop() ?? withoutExt;
  return [normalized, withoutExt, base];
}

function hasPageKey(target: string, lookup: ReadonlySet<string>): boolean {
  return linkLookupKeys(target).some((key) => lookup.has(key));
}

/**
 * 历史遗留的 `[[文件名含#]]` 链接修正：把前 k 个 `#` 当文件名里的 `#` 换成 `Sharp`，
 * 只有能命中已有页面时才返回改写后的目标（如 `wiki/开发工具/C#工业视觉学习路线`
 * → `wiki/开发工具/CSharp工业视觉学习路线`）。
 *
 * 正常标题锚点 `[[页面#小节]]` 换完 `Sharp` 不会命中页面，返回 null 保持原样；
 * `[[C#笔记#小节]]` 这类「文件名含 # + 标题锚点」保留末尾锚点。
 */
export function fixLegacySharpLinkTarget(
  target: string,
  lookup: ReadonlySet<string>,
): string | null {
  if (!target.includes("#")) return null;
  const segments = target.split("#");
  const last = segments.length - 1;
  for (let k = 1; k <= last; k += 1) {
    const head = segments.slice(0, k + 1).join("Sharp");
    const candidate = k === last ? head : `${head}#${segments.slice(k + 1).join("#")}`;
    if (hasPageKey(head, lookup)) return candidate;
  }
  return null;
}

/**
 * 改写正文里历史遗留的 `#` 文件名 wikilink（仅目标能命中已有页面时），
 * 别名 `|标题` 与末尾标题锚点保持原样。
 */
export function rewriteLegacySharpLinks(
  content: string,
  existingPages: readonly string[],
): string {
  if (!content.includes("[[") || !content.includes("#")) return content;
  const lookup = new Set(existingPages.flatMap((path) => linkLookupKeys(path)));
  return content.replace(/(!?\[\[)([^\]\n]+)(\]\])/g, (whole, open, inner, close) => {
    const pipe = inner.indexOf("|");
    const target = pipe >= 0 ? inner.slice(0, pipe) : inner;
    const tail = pipe >= 0 ? inner.slice(pipe) : "";
    const fixed = fixLegacySharpLinkTarget(target, lookup);
    if (!fixed || fixed === target) return whole;
    return `${open}${fixed}${tail}${close}`;
  });
}
