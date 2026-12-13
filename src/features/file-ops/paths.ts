/**
 * 文件操作的纯逻辑：文件名拆分、重名避让、路径拼接、剪贴板格式解析。
 * 不依赖 obsidian 与 Electron，可单测。
 */
import { trimTrailingSlashes, unifySlashes } from "../../core/paths";

/** 比较用路径：统一斜杠、去尾斜杠，按需小写 */
function comparePath(value: string, caseInsensitive: boolean): string {
  const unified = trimTrailingSlashes(unifySlashes(value));
  return caseInsensitive ? unified.toLowerCase() : unified;
}

/** 拆出主名与扩展名（无扩展名时 ext 为空串） */
export function splitName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? { base: name.slice(0, dot), ext: name.slice(dot) } : { base: name, ext: "" };
}

/**
 * 在已有文件名集合里找一个不冲突的名字：`笔记.md` → `笔记 (1).md`。
 * caseInsensitive 用于 Windows / 大小写不敏感的磁盘。
 */
export function nextAvailableName(
  existing: ReadonlySet<string>,
  name: string,
  caseInsensitive = false,
): string {
  const key = (value: string) => (caseInsensitive ? value.toLowerCase() : value);
  const taken = new Set([...existing].map(key));
  if (!taken.has(key(name))) return name;

  const { base, ext } = splitName(name);
  let index = 1;
  let candidate = `${base} (${index})${ext}`;
  while (taken.has(key(candidate))) {
    index += 1;
    candidate = `${base} (${index})${ext}`;
  }
  return candidate;
}

/** 去掉首尾斜杠，统一成 Vault 相对路径（空串表示根目录） */
export function normalizeVaultPath(path: string): string {
  return unifySlashes(path).replace(/^\/+|\/+$/g, "");
}

/** Vault 路径里的目录部分（根目录返回空串） */
export function folderOfVaultPath(path: string): string {
  const normalized = normalizeVaultPath(path);
  const slash = normalized.lastIndexOf("/");
  return slash > 0 ? normalized.slice(0, slash) : "";
}

/** 拼 Vault 路径：文件夹为空表示根目录 */
export function joinVaultPath(folder: string, name: string): string {
  const dir = normalizeVaultPath(folder);
  return dir ? `${dir}/${name}` : name;
}

/** 从本地绝对路径里取文件名（同时兼容 Windows 与 Unix 分隔符） */
export function fileNameOf(fsPath: string): string {
  const parts = fsPath.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : fsPath;
}

/**
 * Windows 剪贴板里 CF_HDROP 的 "FileNameW" 内容：
 * UTF-16LE，多个路径以 \0 分隔、整体以 \0\0 结尾。
 */
export function decodeFileNameW(bytes: Uint8Array): string[] {
  if (!bytes.length) return [];
  let out = "";
  // 逐字符解码，避免奇数长度时抛错
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
  }
  return out
    .split("\u0000")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Windows 的 CF_HDROP：20 字节 DROPFILES 头（pFiles 偏移 + fWide 标记），
 * 后面跟路径列表。有些程序只提供这个格式，不提供 FileNameW。
 */
export function decodeDropFiles(bytes: Uint8Array): string[] {
  if (bytes.length < 20) return [];

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = view.getUint32(0, true);
  const wide = view.getInt32(16, true) !== 0;
  if (offset >= bytes.length) return [];

  const list = bytes.subarray(offset);
  if (wide) return decodeFileNameW(list);

  // 非宽字符：逐字节读到 0 为止
  const result: string[] = [];
  let current = "";
  for (const byte of list) {
    if (byte === 0) {
      if (current) result.push(current);
      current = "";
      continue;
    }
    current += String.fromCharCode(byte);
  }
  if (current) result.push(current);
  return result;
}

/** `file:///C:/x/y.pdf` / `file:///Users/me/y.pdf` → 本地路径 */export function fileUrlToPath(url: string): string | null {
  const text = url.trim();
  if (!text.toLowerCase().startsWith("file://")) return null;

  let path = text.slice("file://".length);
  // UNC：file://server/share → \\server\share
  if (!path.startsWith("/")) return `\\\\${path.replace(/\//g, "\\")}`;

  try {
    path = decodeURIComponent(path);
  } catch {
    /* 编码异常时按原样使用 */
  }

  // Windows 盘符前面会多一个斜杠：/C:/x → C:/x
  if (/^\/[a-zA-Z]:[\\/]/.test(path)) path = path.slice(1);
  return path;
}

/** Linux 剪贴板的 text/uri-list：每行一个 file:// */
export function parseUriList(text: string): string[] {
  const result: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith("#")) continue;
    const path = fileUrlToPath(value);
    if (path) result.push(path);
  }
  return result;
}

/** child 是否位于 parent 目录内（用于判断「是否已经在 Vault 里」） */
export function isPathWithin(parent: string, child: string, caseInsensitive = false): boolean {
  const base = comparePath(parent, caseInsensitive);
  const target = comparePath(child, caseInsensitive);
  if (!base) return false;
  return target === base || target.startsWith(`${base}/`);
}

/** 路径是否指向同一份文件（大小写按平台处理） */
export function samePath(left: string, right: string, caseInsensitive = false): boolean {
  return comparePath(left, caseInsensitive) === comparePath(right, caseInsensitive);
}
