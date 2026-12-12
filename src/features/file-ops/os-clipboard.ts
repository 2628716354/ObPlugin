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
  // Windows 只有 PowerShell 这条路能写出标准文件列表；失败就别碰剪贴板
  //（Electron 的 writeBuffer 写进去的是自定义格式，只会把用户原来的剪贴板冲掉）
  if (platform === "win32") return writeWindowsFileList(paths);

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
  return false;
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
    // 写完立刻读回来校验：Set-Clipboard 成功但数据没落到剪贴板（被别的程序抢占）时能立刻发现
    const script = [
      `Set-Clipboard -LiteralPath @(${list})`,
      "$n = @(Get-Clipboard -Format FileDropList).Count",
      "if ($n -lt 1) { exit 3 }",
    ].join("; ");

    let child: any;
    try {
      child = req("child_process").spawn(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true },
      );
    } catch (error) {
      debugLog(`spawn 失败：${String(error)}`);
      resolve(false);
      return;
    }

    let stderr = "";
    child.stderr?.on("data", (chunk: unknown) => {
      stderr += String(chunk ?? "");
    });

    let settled = false;
    const done = (value: boolean, detail: string): void => {
      if (settled) return;
      settled = true;
      const formats = (): string => (getClipboard()?.availableFormats?.() ?? []).join("|");
      debugLog(`${detail} stderr=${JSON.stringify(stderr.slice(0, 300))} formats=${formats()}`);
      // 再等一会儿看一次：确认不是被别的程序（含 Obsidian 自己）随后把剪贴板冲掉了
      setTimeout(() => debugLog(`+800ms formats=${formats()}`), 800);
      resolve(value);
    };
    child.on("error", (error: unknown) => {
      stderr += `spawn error: ${String(error)}`;
      done(false, "spawn-error");
    });
    child.on("exit", (code: number) => done(code === 0, `exit=${code}`));
    // PowerShell 起不来时别把提示卡太久
    setTimeout(() => done(false, "timeout"), 4000);
  });
}

/** 临时诊断：把每次写剪贴板的结果追加到系统临时目录，排查「外面粘不出文件」 */
function debugLog(line: string): void {
  const req = getNodeRequire();
  if (!req) return;
  try {
    const path = req("path");
    const os = req("os");
    const stamp = new Date().toISOString();
    req("fs").appendFileSync(
      path.join(os.tmpdir(), "obplugin-clipboard.log"),
      `${stamp} ${line}\n`,
    );
  } catch {
    /* 诊断日志失败不影响功能 */
  }
}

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
