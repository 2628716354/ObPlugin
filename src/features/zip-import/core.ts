/**
 * 压缩包导入的纯逻辑：解压条目 → 规划落盘路径 → 重写 Markdown 图片链接。
 *
 * 约定（不依赖 obsidian / DOM，可直接单测）：
 * - `.md` 一律扁平化放到 Vault 根目录（保留文件名，不保留包内层目录）；
 * - 其余文件（图片 / 附件等）按 Obsidian 的「附件文件夹路径」放到指定附件目录，
 *   只取文件名，不保留包内层目录；
 * - 目标路径已存在时自动加 ` (1)` / ` (2)`，绝不覆盖已有笔记或附件；
 * - Markdown 里的本地图片链接（标准 `![alt](path)` 与 Obsidian `![[path|alt]]`）
 *   按「原压缩包路径 → 新附件路径」映射改写，代码围栏 / 行内代码里的文字不碰。
 */
import { maskCode } from "../../core/markdown";
import { fileExtension, isSafeArchiveEntry, safeDecodeUri, unifySlashes } from "../../core/paths";

export interface ZipEntry {
  /** 压缩包内条目名（正斜杠相对路径） */
  name: string;
  data: Uint8Array;
}

export interface ZipImportOptions {
  /** Obsidian 指定的附件目录（Vault 相对路径，空串 / "./" / "/" 表示 Vault 根） */
  attachmentFolder: string;
  /** 目标路径在 Vault 里是否已存在；用于避让重名，不覆盖 */
  exists?: (path: string) => boolean;
}

export interface ZipWrittenFile {
  path: string;
  bytes: number;
}

export interface ZipWrittenAttachment extends ZipWrittenFile {
  /** 附件原始字节，供 vault.adapter.writeBinary 写盘 */
  data: Uint8Array;
}

export interface ZipWrittenMarkdown extends ZipWrittenFile {
  /** 已重写图片链接的 UTF-8 正文 */
  content: string;
}

export interface ZipImportPlan {
  markdown: ZipWrittenMarkdown[];
  attachments: ZipWrittenAttachment[];
  /** 被跳过的条目（目录、__MACOSX、AppleDouble 等） */
  skipped: string[];
  /** 指向包内不存在附件的本地图片链接（保持原样，提示用户核对） */
  unresolvedLinks: { mdPath: string; link: string }[];
}

/** 把 Obsidian `attachmentFolderPath` 归一成 Vault 相对目录；无效 / 指向根时返回空串 */
export function resolveAttachmentFolder(raw: string | null | undefined): string {
  const trimmed = unifySlashes(raw ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || trimmed === "." || trimmed === "./") return "";
  const segments = trimmed.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) return "";
  return segments.join("/");
}

/** 把 Vault 相对路径拼成 Markdown 链接可用的路径：只转义会破坏语法的字符，保留中文可读 */
export function encodeMarkdownLinkPath(path: string): string {
  return path.replace(/[\s()?#%]/g, (char) => {
    if (char === " ") return "%20";
    if (char === "(") return "%28";
    if (char === ")") return "%29";
    if (char === "#") return "%23";
    if (char === "?") return "%3F";
    return "%25";
  });
}

const HTML_TAG_NAMES = new Set(
  "a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr track u ul var video wbr".split(
    " ",
  ),
);
const HTML_VOID_TAGS = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);
/** 形如 `<Object>` / `<E extends Delayed>` / `</i>` 的 HTML 标签写法 */
const HTML_LIKE_TAG_RE = /^<\/?([A-Za-z][A-Za-z0-9:-]*)(?=[\s/>])[^<>\n]*>/;

/**
 * 转义正文里会被误认成 HTML 标签的尖括号（书稿中的 Java 泛型如 `List<Object>`），
 * 避免未闭合的 `<Object>` 吞掉后续正文与代码块；渲染时 `&lt;` 仍显示为 `<`。
 *
 * 保护范围：代码块 / 行内代码、YAML frontmatter、HTML 注释、尖括号链接目标、
 * `<https://...>` 自动链接，以及同一行内成对出现的合法 HTML 标签（如 `<i>not</i>`）
 * 与空元素（如 `<br>`）。
 */
export function escapeMarkdownAngleBrackets(content: string): string {
  const masked = maskCode(content);
  const protectedMask = masked.split("");
  const protect = (from: number, to: number): void => {
    for (let i = from; i < to && i < protectedMask.length; i += 1) {
      if (protectedMask[i] === content[i]) protectedMask[i] = "\0";
    }
  };

  // YAML frontmatter
  if (/^\uFEFF?---\r?\n/.test(content)) {
    const end = content.search(/\r?\n---[ \t]*(?:\r?\n|$)/);
    if (end > 0) {
      const closeStart = end + 1;
      const closeEnd = content.indexOf("\n", closeStart);
      protect(0, closeEnd === -1 ? content.length : closeEnd + 1);
    }
  }
  // HTML 注释
  for (const match of content.matchAll(/<!--[\s\S]*?-->/g)) {
    protect(match.index ?? 0, (match.index ?? 0) + match[0].length);
  }
  // 尖括号形式的 Markdown 链接目标与自动链接
  for (const match of content.matchAll(/(?:!?\[[^\]]*\])\(<[^<>\n]+>|<(?:[a-z][a-z0-9+.-]*:|\S+@\S+\.)[^<>\n]*>/gi)) {
    const start = match.index ?? 0;
    const lt = match[0].indexOf("<");
    if (lt >= 0) protect(start + lt, start + match[0].length);
  }

  let out = "";
  let cursor = 0;
  let lineStart = 0;
  let keptOpenTags = new Set<string>();
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === "\n") {
      lineStart = i + 1;
      keptOpenTags = new Set();
    }
    if (content[i] !== "<" || protectedMask[i] !== "<") continue;
    const rest = content.slice(i);
    const match = HTML_LIKE_TAG_RE.exec(rest);
    if (!match) continue;

    const isClosing = match[0].startsWith("</");
    const name = match[1].toLowerCase();
    const prev = i > lineStart ? content[i - 1] : "";
    const attachedToWord = /[\w\]>)]/.test(prev);
    const isKnownHtml = HTML_TAG_NAMES.has(name);
    let keep = false;
    if (!isClosing && attachedToWord) {
      keep = false; // `List<Object>` / `Stack<List<String>>`：泛型紧贴类型名
    } else if (!isKnownHtml) {
      keep = false; // `<String>` / `<T>` / `<E extends Delayed>`：非 HTML 标签
    } else if (HTML_VOID_TAGS.has(name)) {
      keep = true;
    } else if (isClosing) {
      keep = keptOpenTags.has(name);
      if (keep) keptOpenTags.delete(name);
    } else {
      // 只保留同一行内成对闭合的合法 HTML 标签，避免未闭合标签吞掉后续内容
      const closingRe = new RegExp(`</${match[1]}\\s*>`, "i");
      const lineEnd = content.indexOf("\n", i) === -1 ? content.length : content.indexOf("\n", i);
      keep = closingRe.test(content.slice(i + match[0].length, lineEnd));
      if (keep) keptOpenTags.add(name);
    }
    if (keep) continue;

    out += content.slice(cursor, i) + "&lt;";
    cursor = i + 1;
  }
  return out + content.slice(cursor);
}

function basenameOf(path: string): string {
  return path.split("/").pop() ?? "";
}

function splitExt(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot) } : { stem: name, ext: "" };
}

function joinVaultPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

function normalizeEntryPath(name: string): string {
  return unifySlashes(name).replace(/^\.\/+/, "").replace(/^\/+/, "");
}

function isIgnoredEntry(name: string): boolean {
  if (name.endsWith("/")) return true;
  if (name.startsWith("__MACOSX/") || name.startsWith("._")) return true;
  const base = basenameOf(name).toLowerCase();
  return base === ".ds_store" || base === "thumbs.db";
}

/** 重名避让：加 ` (1)`、` (2)`，绝不覆盖 */
function uniquePath(path: string, taken: Set<string>, exists: (path: string) => boolean): string {
  if (!exists(path)) {
    taken.add(path);
    return path;
  }
  const { stem, ext } = splitExt(path);
  for (let index = 1; index < 1000; index += 1) {
    const candidate = `${stem} (${index})${ext}`;
    if (!exists(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  throw new Error(`无法为重名文件分配路径：${path}`);
}

/** 从 Markdown 链接目标解析到压缩包附件的新路径；找不到返回 null */
function resolveAttachment(
  rawTarget: string,
  byEntryPath: Map<string, string>,
): string | null {
  const decoded = safeDecodeUri(rawTarget.trim().replace(/^<|>$/g, ""));
  const key = normalizeEntryPath(decoded).toLowerCase();
  if (!key) return null;
  const exact = byEntryPath.get(key);
  if (exact) return exact;
  // 只写文件名时按 basename 兜底；重名则不做猜测
  const base = basenameOf(key);
  const matches = [...byEntryPath.entries()].filter(([entry]) => basenameOf(entry) === base);
  return matches.length === 1 ? matches[0][1] : null;
}

function isExternalTarget(target: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target.trim());
}

// 目标路径可能带空格（如书稿导出的 `Effective Java中文版_完整版.assets/page_001.jpg`），
// 也可能带成对括号（`图(1).png`）；目标仍限制在单行内，避免跨段吞掉正文。
// 可选标题（`"title"`）与 `<...>` 包裹的写法继续保持兼容。
const MD_LINK_RE =
  /(!?\[[^\]]*\])\((<[^<>\n]+>|(?:[^()\n]|\([^()\n]*\))+?)([ \t]+"[^"\n]*")?\)/g;
const WIKI_EMBED_RE = /!\[\[([^\]]+)\]\]/g;

function unwrapTarget(target: string): string {
  const trimmed = target.trim();
  return trimmed.startsWith("<") && trimmed.endsWith(">")
    ? trimmed.slice(1, -1).trim()
    : trimmed;
}

/** 重写一篇 Markdown 的本地图片 / 附件链接 */
function rewriteMarkdown(
  content: string,
  mdPath: string,
  byEntryPath: Map<string, string>,
  unresolved: ZipImportPlan["unresolvedLinks"],
): string {
  const masked = maskCode(content);
  const outsideCode = (index: number): boolean => masked[index] === content[index];

  let next = content.replace(
    MD_LINK_RE,
    (match, prefix: string, target: string, title: string | undefined, offset: number) => {
      if (!outsideCode(offset + prefix.length)) return match;
      const linkTarget = unwrapTarget(target);
      if (isExternalTarget(linkTarget)) return match;
      const resolved = resolveAttachment(linkTarget, byEntryPath);
      if (!resolved) {
        if (prefix.startsWith("!")) unresolved.push({ mdPath, link: match });
        return match;
      }
      return `${prefix}(${encodeMarkdownLinkPath(resolved)}${title ?? ""})`;
    },
  );

  const maskedWiki = maskCode(next);
  next = next.replace(WIKI_EMBED_RE, (match, body: string, offset: number) => {
    if (maskedWiki[offset] !== next[offset]) return match;
    const [rawTarget, ...aliasParts] = body.split("|");
    const target = (rawTarget ?? "").split("#")[0];
    if (isExternalTarget(target)) return match;
    const resolved = resolveAttachment(target, byEntryPath);
    if (!resolved) {
      unresolved.push({ mdPath, link: match });
      return match;
    }
    const alias = aliasParts.length > 0 ? `|${aliasParts.join("|")}` : "";
    return `![[${resolved}${alias}]]`;
  });

  return next;
}

/**
 * 把解压出的条目规划成落盘清单；不安全的条目名（Zip Slip）直接抛错。
 */
export function planZipImport(
  entries: Iterable<ZipEntry>,
  options: ZipImportOptions,
): ZipImportPlan {
  const attachmentFolder = resolveAttachmentFolder(options.attachmentFolder);
  const taken = new Set<string>();
  const exists = (path: string): boolean => taken.has(path) || Boolean(options.exists?.(path));

  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const marked: ZipEntry[] = [];
  const skipped: string[] = [];
  for (const entry of sorted) {
    // Windows 打包工具常把目录分隔符写成反斜杠（如 assets\fig.png），
    // 先统一成 / 再做 Zip Slip 判定：既兼容真实世界的包，也照样拦住 .. / 绝对路径 / 盘符
    const name = unifySlashes(entry.name);
    if (!isSafeArchiveEntry(name)) {
      throw new Error(`压缩包包含不安全的路径，已中止导入：${entry.name}`);
    }
    if (isIgnoredEntry(name)) {
      skipped.push(entry.name);
      continue;
    }
    marked.push({ name: normalizeEntryPath(name), data: entry.data });
  }

  const markdownEntries = marked.filter((entry) => fileExtension(entry.name) === "md");
  const attachmentEntries = marked.filter((entry) => fileExtension(entry.name) !== "md");

  // 先分配附件路径，建立「原条目路径 → 新附件路径」映射，再改 Markdown 链接
  const byEntryPath = new Map<string, string>();
  const attachments: ZipWrittenAttachment[] = [];
  for (const entry of attachmentEntries) {
    const name = basenameOf(entry.name);
    if (!name) {
      skipped.push(entry.name);
      continue;
    }
    const target = uniquePath(joinVaultPath(attachmentFolder, name), taken, exists);
    byEntryPath.set(entry.name.toLowerCase(), target);
    attachments.push({ path: target, bytes: entry.data.byteLength, data: entry.data });
  }

  const markdown: ZipWrittenMarkdown[] = [];
  const unresolvedLinks: ZipImportPlan["unresolvedLinks"] = [];
  const decoder = new TextDecoder("utf-8");
  const encoder = new TextEncoder();
  for (const entry of markdownEntries) {
    const name = basenameOf(entry.name);
    if (!name) {
      skipped.push(entry.name);
      continue;
    }
    const path = uniquePath(name, taken, exists);
    const original = decoder.decode(entry.data);
    const rewritten = rewriteMarkdown(original, path, byEntryPath, unresolvedLinks);
    const content = escapeMarkdownAngleBrackets(rewritten);
    markdown.push({ path, content, bytes: encoder.encode(content).byteLength });
  }

  return { markdown, attachments, skipped, unresolvedLinks };
}

/** 只接受 .zip 文件（大小写不敏感），用于文件选择 / 拖拽 / 粘贴的统一校验 */
export function isZipName(name: string): boolean {
  return fileExtension(name) === "zip";
}

/**
 * 从剪贴板文本里解析出本地 .zip 路径；不是路径或不是 .zip 时返回 null。
 *
 * 资源管理器「复制文件」后 Ctrl+V 到 Electron 时，有的环境会直接给 `clipboardData.files`，
 * 有的只给纯文本路径（Windows 盘符路径或 `file://` URL）。这里兜底解析后者。
 */
export function zipPathFromClipboardText(text: string): string | null {
  const firstLine = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return null;

  let path = firstLine;
  // 拒绝 http/https 等远程 URL：这里只处理本地文件路径
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path) && !/^file:\/\//i.test(path)) {
    return null;
  }
  if (/^file:\/\//i.test(path)) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      path = decodeURIComponent(path.replace(/^file:\/\//i, ""));
    }
    // file:///C:/foo/bar.zip → C:/foo/bar.zip
    path = path.replace(/^\/([A-Za-z]:)/, "$1");
  }
  path = path.replace(/^["']|["']$/g, "").trim();
  return isZipName(path) ? path : null;
}
