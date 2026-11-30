/**
 * 【保存层】
 * 三种落盘方式：Vault 内目录、桌面端本地绝对路径、系统原生「另存为」对话框。
 * 拿不到原生对话框时降级为写入 Vault 根目录，保证功能可用。
 *
 * DOCX / PDF 共用同一套对话框与写入逻辑，差异只剩文件名后缀与对话框文案。
 */
import { App, Notice, normalizePath } from "obsidian";

interface ElectronDialog {
  showSaveDialogSync?: (window: unknown, options: Record<string, unknown>) => string | undefined;
}

type NodeRequire = (id: string) => any;

/** 取 Electron 渲染进程可用的 Node require（Obsidian 桌面端注入在 window 上） */
function getNodeRequire(): NodeRequire | null {
  const customWindow = window as unknown as { require?: NodeRequire };
  return typeof customWindow.require === "function" ? customWindow.require : null;
}

/**
 * 依次尝试 @electron/remote 与 electron.remote 获取 dialog。
 * 新版 Electron 已默认移除 remote，两处都失败时返回 null。
 */
function getElectronDialog(): ElectronDialog | null {
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) return null;

  try {
    const remote = nodeRequire("@electron/remote");
    if (remote?.dialog?.showSaveDialogSync) return remote.dialog as ElectronDialog;
  } catch {
    /* 未内置 @electron/remote，继续尝试 electron.remote */
  }

  try {
    const electron = nodeRequire("electron");
    if (electron?.remote?.dialog?.showSaveDialogSync) return electron.remote.dialog as ElectronDialog;
  } catch {
    /* Electron 新版本已移除 remote */
  }

  return null;
}

export interface SaveResult {
  /** 实际写入的路径 */
  path: string;
  /** 是否覆盖了已存在的同名文件 */
  overwrote: boolean;
}

/* ============================ 系统另存为对话框 ============================ */

interface DialogOptions {
  title: string;
  /** 已 sanitize、已带扩展名的默认文件名 */
  fileName: string;
  filterName: string;
  /** 不带点的扩展名，用于 filters 与补后缀 */
  extension: string;
}

/**
 * DOCX / PDF 共用的「另存为」流程：
 * 对话框正常弹出时，undefined = 用户取消（不降级）；调用异常才降级写 Vault 根目录。
 */
async function saveWithDialog(
  app: App,
  bytes: Uint8Array,
  options: DialogOptions,
  overwrite: boolean,
): Promise<SaveResult | null> {
  const dialog = getElectronDialog();
  if (dialog?.showSaveDialogSync) {
    let target: string | undefined;
    let dialogFailed = false;

    try {
      target = dialog.showSaveDialogSync(undefined, {
        title: options.title,
        defaultPath: options.fileName,
        buttonLabel: "导出",
        filters: [{ name: options.filterName, extensions: [options.extension] }],
        properties: ["createDirectory", "showOverwriteConfirmation"],
      });
    } catch (error) {
      dialogFailed = true;
      console.warn("[obplugin] 系统保存对话框调用失败，改用 Vault 保存：", error);
    }

    if (!dialogFailed) {
      if (typeof target !== "string" || !target) return null;

      const outputPath = withExtension(target, `.${options.extension}`);
      const nodeRequire = getNodeRequire();
      if (!nodeRequire) throw new Error("当前环境不支持写入本地文件");
      const fs = nodeRequire("fs");
      // 系统对话框已做过覆盖确认，这里只记录是否为覆盖
      const overwrote = Boolean(fs.existsSync(outputPath));
      // Node 的 writeFileSync 原生支持 Uint8Array，无需再转 Buffer
      fs.writeFileSync(outputPath, bytes);
      return { path: outputPath, overwrote };
    }
  }

  new Notice("未能调起系统保存对话框，已改为保存到 Vault 根目录");
  return writeToVault(app, bytes, options.fileName, "", overwrite);
}

/* ============================ 对外保存入口 ============================ */

/** 保存 DOCX：弹系统另存为；fileName 不必带扩展名 */
export async function saveDocx(
  app: App,
  bytes: Uint8Array,
  defaultFileName: string,
  overwrite = false,
): Promise<SaveResult | null> {
  return saveWithDialog(
    app,
    bytes,
    {
      title: "导出为内嵌图片 DOCX",
      fileName: sanitizeFileName(withExtension(defaultFileName, ".docx")),
      filterName: "Word 文档",
      extension: "docx",
    },
    overwrite,
  );
}

/** 保存 PDF：配置了目录直接写入，否则弹系统另存为 */
export async function savePdf(
  app: App,
  bytes: Uint8Array,
  defaultFileName: string,
  folder: string,
  overwrite = false,
): Promise<SaveResult | null> {
  const fileName = sanitizeFileName(withExtension(defaultFileName, ".pdf"));
  if (folder.trim()) return saveFileToFolder(app, bytes, fileName, folder, overwrite);

  return saveWithDialog(
    app,
    bytes,
    { title: "导出为 PDF", fileName, filterName: "PDF 文档", extension: "pdf" },
    overwrite,
  );
}

/** 保存 DOCX 到目录（补 .docx 扩展名后转交通用实现） */
export async function saveDocxToFolder(
  app: App,
  bytes: Uint8Array,
  defaultFileName: string,
  folder: string,
  overwrite = false,
): Promise<SaveResult> {
  return saveFileToFolder(
    app,
    bytes,
    sanitizeFileName(withExtension(defaultFileName, ".docx")),
    folder,
    overwrite,
  );
}

/**
 * 保存到指定目录（Vault 内相对路径或桌面端绝对路径），fileName 需自带扩展名。
 * 绝对/相对判定、目录创建、重名处理都收敛到这里。
 */
export async function saveFileToFolder(
  app: App,
  bytes: Uint8Array,
  fileName: string,
  folder: string,
  overwrite = false,
): Promise<SaveResult> {
  const raw = folder.trim();
  if (isAbsoluteFolder(raw)) return writeToLocalFolder(bytes, fileName, raw, overwrite);

  const dir = normalizePath(raw.replace(/^\/+|\/+$/g, ""));
  return writeToVault(app, bytes, fileName, dir === "." ? "" : dir, overwrite);
}

/* ============================ 写入实现 ============================ */

/** 只拷贝 Uint8Array 自身覆盖的字节区间，避免把底层更大的 ArrayBuffer 写进去 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Vault 内写入（根目录或子目录），overwrite=false 时自动避开重名 */
async function writeToVault(
  app: App,
  bytes: Uint8Array,
  fileName: string,
  dir: string,
  overwrite: boolean,
): Promise<SaveResult> {
  if (dir && !(await app.vault.adapter.exists(dir))) {
    await ensureVaultFolder(app, dir);
  }

  const { base, ext } = splitName(fileName);
  const join = (name: string) => normalizePath(dir ? `${dir}/${name}` : name);

  let path = join(`${base}${ext}`);
  if (!overwrite) {
    let index = 1;
    while (app.vault.getAbstractFileByPath(path)) {
      path = join(`${base} (${index++})${ext}`);
    }
  }

  const existed = await app.vault.adapter.exists(path);
  await app.vault.adapter.writeBinary(path, toArrayBuffer(bytes));
  return { path, overwrote: existed };
}

/** adapter.mkdir 不保证递归创建，逐级补齐每一层，兑现「目录不存在会自动创建」 */
async function ensureVaultFolder(app: App, dir: string): Promise<void> {
  let current = "";
  for (const part of dir.split("/").filter(Boolean)) {
    current = current ? `${current}/${part}` : part;
    if (!(await app.vault.adapter.exists(current))) {
      await app.vault.adapter.mkdir(current);
    }
  }
}

/** 写入本地磁盘目录（目录不存在时递归创建；overwrite=false 时重名自动加序号） */
function writeToLocalFolder(
  bytes: Uint8Array,
  fileName: string,
  folder: string,
  overwrite = false,
): SaveResult {
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) throw new Error("当前环境不支持写入本地文件（仅桌面端可用）");

  const fs = nodeRequire("fs");
  const path = nodeRequire("path");

  fs.mkdirSync(folder, { recursive: true });

  const { base, ext } = splitName(fileName);
  let target = path.join(folder, `${base}${ext}`);
  if (!overwrite) {
    let index = 1;
    while (fs.existsSync(target)) {
      target = path.join(folder, `${base} (${index++})${ext}`);
    }
  }

  const existed = fs.existsSync(target);
  fs.writeFileSync(target, bytes);
  return { path: target, overwrote: existed };
}

/* ============================ 小工具 ============================ */

function withExtension(path: string, ext: string): string {
  return path.toLowerCase().endsWith(ext) ? path : `${path}${ext}`;
}

/** 拆出主名与扩展名（无扩展名时 ext 为空串） */
function splitName(fileName: string): { base: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? { base: fileName.slice(0, dot), ext: fileName.slice(dot) } : { base: fileName, ext: "" };
}

/** 常见 Unix/macOS 绝对目录前缀；不在此列的 /xxx 一律按 Vault 相对路径处理 */
const UNIX_ABS_PREFIX = /^\/(?:Users|home|Volumes|mnt|var|tmp|private|opt)\//i;

/** 是否为本地绝对路径（Windows 盘符 / UNC / Unix 主目录） */
function isAbsoluteFolder(value: string): boolean {
  if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\")) return true;
  // 只认 /Users/...、/home/... 这类明确的多级路径，避免把 Windows 用户常写的
  // 「/导出/DOCX」（前导斜杠的 Vault 相对路径）误判成本地磁盘根路径。
  return UNIX_ABS_PREFIX.test(value);
}

/** 去掉 Windows/macOS 文件名中的非法字符 */
function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "未命名";
}
