/**
 * 系统剪贴板里的文件读写（仅桌面端）。
 *
 * Obsidian 的文件列表不处理「从资源管理器复制过来的文件」，因为 Chromium 的
 * paste 事件拿不到 CF_HDROP 里的路径；这里直接走 Electron 的 clipboard：
 * - Windows：FileNameW（UTF-16LE 路径列表）或 CF_HDROP（DROPFILES 结构）
 * - macOS：public.file-url
 * - Linux：text/uri-list
 * 写入方向同理，让 Ctrl+C 一个 Vault 文件后可以粘到别的程序里。
 */
import { getNodeRequire } from "../../core/node";
import { decodeDropFiles, decodeFileNameW, fileUrlToPath, parseUriList } from "./paths";

interface ElectronClipboard {
  availableFormats(type?: "selection" | "clipboard"): string[];
  readBuffer(format: string): Uint8Array;
  readText?(type?: "selection" | "clipboard"): string;
  writeBuffer(format: string, buffer: Uint8Array): void;
  writeText(text: string, type?: "selection" | "clipboard"): void;
}

/** 可能承载文件路径的剪贴板格式（大小写不敏感比较） */
const FILE_FORMATS = ["FileNameW", "CF_HDROP", "FileName", "public.file-url", "text/uri-list"];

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
  const lower = formats.map((item) => item.toLowerCase());

  // 即使 availableFormats 没列出，也把候选格式试一遍：不同 Electron 版本的清单口径不一致
  const read = (name: string): Uint8Array | null => {
    try {
      const bytes = clipboard.readBuffer(name);
      return bytes?.length ? bytes : null;
    } catch {
      return null;
    }
  };

  const candidates = FILE_FORMATS.map((name) => ({
    name,
    listed: lower.includes(name.toLowerCase()),
  }));
  // 已列出的优先，其余作为兜底
  candidates.sort((a, b) => Number(b.listed) - Number(a.listed));

  for (const { name } of candidates) {
    const bytes = read(name);
    if (!bytes) continue;

    const key = name.toLowerCase();
    if (key === "filenamew" || key === "filename") {
      const paths = decodeFileNameW(bytes);
      if (paths.length) return paths;
    } else if (key === "cf_hdrop") {
      const paths = decodeDropFiles(bytes);
      if (paths.length) return paths;
    } else if (key === "public.file-url") {
      const path = fileUrlToPath(decodeUtf8(bytes));
      if (path) return [path];
    } else if (key === "text/uri-list") {
      const paths = parseUriList(decodeUtf8(bytes));
      if (paths.length) return paths;
    }
  }

  // 兜底：某些程序只写纯文本路径（一行一个）
  const text = readClipboardText(clipboard);
  if (text) {
    const existing = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && existsOnDisk(line));
    if (existing.length) return existing;
  }

  return [];
}

/**
 * 把文件路径写进系统剪贴板：成功后可以在资源管理器 / 聊天窗口里直接粘贴。
 *
 * Windows 必须放**真正的 CF_HDROP**（资源管理器只认它），而 Electron 的
 * `clipboard.writeBuffer` 做不到两件事：
 * 1. 传入的格式名是「注册名」而不是系统格式号，写进去的是个同名自定义格式；
 * 2. 它每调一次就清空一次剪贴板，先写 CF_HDROP 再写 FileNameW 会把前者冲掉。
 * 所以 Windows 下改走 PowerShell 的 `Set-Clipboard -Path`（系统 API，写出的是标准
 * 文件列表），失败才退回 `writeBuffer`（只写一种格式，至少本插件自己的粘贴还能用）。
 */
export async function writeClipboardFilePaths(paths: string[]): Promise<boolean> {
  if (paths.length === 0) return false;

  const platform = platformName();
  if (platform === "win32" && (await writeWindowsFileList(paths))) return true;

  const clipboard = getClipboard();
  const Buffer = getBuffer();
  if (!clipboard || !Buffer) return false;

  if (platform === "darwin") {
    return tryWrite(clipboard, "public.file-url", Buffer.from(toFileUrl(paths[0]), "utf8"));
  }
  if (platform === "linux") {
    return tryWrite(
      clipboard,
      "text/uri-list",
      Buffer.from(paths.map(toFileUrl).join("\r\n"), "utf8"),
    );
  }
  // Windows 兜底：只写一种格式（多写会互相覆盖）
  return tryWrite(clipboard, "CF_HDROP", Buffer.from(dropFilesBuffer(paths)));
}

/** Windows：用 PowerShell 放真正的文件列表；返回是否成功 */
function writeWindowsFileList(paths: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const req = getNodeRequire();
    if (!req) {
      resolve(false);
      return;
    }

    const list = paths.map((path) => `'${path.replace(/'/g, "''")}'`).join(",");
    let child: any;
    try {
      child = req("child_process").spawn(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", `Set-Clipboard -LiteralPath @(${list})`],
        { windowsHide: true },
      );
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    const done = (value: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    child.on("error", () => done(false));
    child.on("exit", (code: number) => done(code === 0));
    // PowerShell 起不来时别把提示卡太久
    setTimeout(() => done(false), 4000);
  });
}

/** DROPFILES 结构：20 字节头 + UTF-16LE 路径列表（双 \0 结尾） */
function dropFilesBuffer(paths: string[]): Uint8Array {
  const list = BufferLike.from(`${paths.join("\u0000")}\u0000\u0000`, "utf16le");
  const header = new Uint8Array(20);
  const view = new DataView(header.buffer);
  view.setUint32(0, 20, true); // pFiles：文件列表相对结构开头的偏移
  view.setInt32(16, 1, true); // fWide：宽字符
  const result = new Uint8Array(header.length + list.length);
  result.set(header, 0);
  result.set(list, header.length);
  return result;
}

/** 极小的 Buffer 工厂：避免在模块顶部依赖 Node */
const BufferLike = {
  from(text: string, encoding: string): Uint8Array {
    const req = getNodeRequire();
    if (req) return req("buffer").Buffer.from(text, encoding);
    // 没有 Node 时手工编码 UTF-16LE（理论上不会走到，写剪贴板本来就要 Node）
    const bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      bytes[i * 2] = code & 0xff;
      bytes[i * 2 + 1] = code >> 8;
    }
    return bytes;
  },
};

function tryWrite(clipboard: ElectronClipboard, format: string, data: Uint8Array): boolean {
  try {
    clipboard.writeBuffer(format, data);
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
