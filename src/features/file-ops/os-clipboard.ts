/**
 * 系统剪贴板里的文件读写（仅桌面端）。
 *
 * Obsidian 的文件列表不处理「从资源管理器复制过来的文件」，因为 Chromium 的
 * paste 事件拿不到 CF_HDROP 里的路径；这里直接走 Electron 的 clipboard：
 * - Windows：FileNameW（UTF-16LE，多个路径以 \0 分隔）
 * - macOS：public.file-url
 * - Linux：text/uri-list
 * 写入方向同理，让我们能 Ctrl+C 一个 Vault 文件后粘到别的程序里。
 */
import { getNodeRequire } from "../../core/node";
import { decodeFileNameW, fileUrlToPath, parseUriList } from "./paths";

interface ElectronClipboard {
  availableFormats(type?: "selection" | "clipboard"): string[];
  readBuffer(format: string): Uint8Array;
  readText?(type?: "selection" | "clipboard"): string;
  writeBuffer(format: string, buffer: Uint8Array): void;
  writeText(text: string, type?: "selection" | "clipboard"): void;
}

function getClipboard(): ElectronClipboard | null {
  const req = getNodeRequire();
  if (!req) return null;
  try {
    const electron = req("electron");
    return (electron?.clipboard as ElectronClipboard) ?? null;
  } catch {
    return null;
  }
}

/** 当前平台（拿不到 Node 时返回空串） */
export function platformName(): string {
  const req = getNodeRequire();
  if (!req) return "";
  try {
    return String(req("process").platform ?? "");
  } catch {
    return "";
  }
}

function getBuffer(): any | null {
  const req = getNodeRequire();
  if (!req) return null;
  try {
    return req("buffer").Buffer;
  } catch {
    return null;
  }
}

/** 剪贴板里被复制的文件绝对路径（没有则返回空数组） */
export function readClipboardFilePaths(): string[] {
  const clipboard = getClipboard();
  if (!clipboard) return [];

  let formats: string[] = [];
  try {
    formats = clipboard.availableFormats() ?? [];
  } catch {
    formats = [];
  }
  const has = (name: string) => formats.some((item) => item.toLowerCase() === name.toLowerCase());

  // Windows：CF_HDROP 的路径列表
  if (has("FileNameW")) {
    const paths = decodeFileNameW(clipboard.readBuffer("FileNameW"));
    if (paths.length) return paths;
  }

  // macOS：单个文件 URL
  if (has("public.file-url")) {
    const text = decodeUtf8(clipboard.readBuffer("public.file-url"));
    const path = fileUrlToPath(text);
    if (path) return [path];
  }

  // Linux：text/uri-list
  if (has("text/uri-list")) {
    const paths = parseUriList(decodeUtf8(clipboard.readBuffer("text/uri-list")));
    if (paths.length) return paths;
  }

  // 兜底：某些程序只写纯文本路径（一行一个）
  const text = readClipboardText(clipboard);
  if (text) {
    const candidates = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const existing = candidates.filter((line) => existsOnDisk(line));
    if (existing.length) return existing;
  }

  return [];
}

/** 把文件路径写进系统剪贴板：成功后可以在资源管理器 / 聊天窗口里直接粘贴 */
export function writeClipboardFilePaths(paths: string[]): boolean {
  const clipboard = getClipboard();
  const Buffer = getBuffer();
  if (!clipboard || !Buffer || paths.length === 0) return false;

  const platform = platformName();
  try {
    if (platform === "win32") {
      // 两个 \0 结尾：列表结束标记
      const text = `${paths.join("\u0000")}\u0000\u0000`;
      clipboard.writeBuffer("FileNameW", Buffer.from(text, "utf16le"));
      return true;
    }
    if (platform === "darwin") {
      const url = toFileUrl(paths[0]);
      clipboard.writeBuffer("public.file-url", Buffer.from(url, "utf8"));
      return true;
    }
    const urls = paths.map(toFileUrl).join("\r\n");
    clipboard.writeBuffer("text/uri-list", Buffer.from(urls, "utf8"));
    return true;
  } catch {
    return false;
  }
}

function readClipboardText(clipboard: ElectronClipboard): string {
  try {
    if (typeof clipboard.readText === "function") return clipboard.readText() ?? "";
  } catch {
    /* 忽略 */
  }
  return "";
}

function decodeUtf8(bytes: Uint8Array): string {
  const Buffer = getBuffer();
  if (!Buffer) return "";
  try {
    return Buffer.from(bytes).toString("utf8").replace(/\u0000+$/g, "");
  } catch {
    return "";
  }
}

/** 纯文本兜底时校验路径真实存在，避免把普通文本当文件 */
function existsOnDisk(path: string): boolean {
  const req = getNodeRequire();
  if (!req) return false;
  try {
    return req("fs").existsSync(path);
  } catch {
    return false;
  }
}

function toFileUrl(path: string): string {
  const unified = path.replace(/\\/g, "/");
  return `file://${unified.startsWith("/") ? "" : "/"}${unified}`;
}
