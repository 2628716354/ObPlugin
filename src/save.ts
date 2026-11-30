/**
 * 【保存弹窗层】
 * 桌面端：通过 Electron 的远程 dialog 拉起系统原生「另存为」对话框，
 * 用户可自由选择任意本地路径与文件名，确认后用 Node fs 写入二进制。
 *
 * 若当前 Obsidian/Electron 版本拿不到原生对话框（remote 被移除），
 * 自动降级为写入 Vault 根目录，保证功能可用。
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

/**
 * 保存 docx 二进制。
 * @returns 实际保存的路径；用户取消时返回 null
 */
export interface SaveResult {
  /** 实际写入的路径 */
  path: string;
  /** 是否覆盖了已存在的同名文件 */
  overwrote: boolean;
}

export async function saveDocx(
  app: App,
  bytes: Uint8Array,
  defaultFileName: string,
  overwrite = false,
): Promise<SaveResult | null> {
  const fileName = sanitizeFileName(withDocxExtension(defaultFileName));
  const dialog = getElectronDialog();

  if (dialog?.showSaveDialogSync) {
    let target: string | undefined;
    let dialogFailed = false;

    try {
      target = dialog.showSaveDialogSync(undefined, {
        title: "导出为内嵌图片 DOCX",
        defaultPath: fileName,
        buttonLabel: "导出",
        filters: [{ name: "Word 文档", extensions: ["docx"] }],
        properties: ["createDirectory", "showOverwriteConfirmation"],
      });
    } catch (error) {
      dialogFailed = true;
      console.warn("[docx-image-export] 系统保存对话框调用失败，改用 Vault 保存：", error);
    }

    // 对话框正常弹出：undefined 表示用户取消，直接结束（不降级写 Vault）
    if (!dialogFailed) {
      if (typeof target !== "string" || !target) return null;

      const outputPath = withDocxExtension(target);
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

  // —— 降级：写入 Vault 根目录 ——
  new Notice("未能调起系统保存对话框，已改为保存到 Vault 根目录");
  return writeIntoVault(app, bytes, fileName, overwrite);
}

/** 写入 Vault 根目录（overwrite=false 时自动避开重名文件） */
async function writeIntoVault(
  app: App,
  bytes: Uint8Array,
  fileName: string,
  overwrite = false,
): Promise<SaveResult> {
  const base = fileName.replace(/\.docx$/i, "");
  let path = normalizePath(`${base}.docx`);
  if (!overwrite) {
    let index = 1;
    while (app.vault.getAbstractFileByPath(path)) {
      path = normalizePath(`${base} (${index++}).docx`);
    }
  }

  const existed = await app.vault.adapter.exists(path);
  // 只拷贝 Uint8Array 自身覆盖的字节区间，避免把底层更大的 ArrayBuffer 写进去
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await app.vault.adapter.writeBinary(path, buffer as ArrayBuffer);
  return { path, overwrote: existed };
}

/**
 * 保存到 Vault 内指定目录（目录不存在时自动创建），自动避开重名。
 * 用于「默认导出目录」配置：配置后跳过系统另存为对话框。
 */
export async function saveDocxToFolder(
  app: App,
  bytes: Uint8Array,
  defaultFileName: string,
  folder: string,
  overwrite = false,
): Promise<SaveResult> {
  const fileName = sanitizeFileName(withDocxExtension(defaultFileName));
  const raw = folder.trim();

  // 绝对路径（D:\xxx、D:/xxx、\\server\share）：桌面端直接写本地磁盘
  if (isAbsoluteFolder(raw)) return writeToLocalFolder(bytes, fileName, raw, overwrite);

  const dir = normalizePath(raw.replace(/^\/+|\/+$/g, ""));

  if (!dir || dir === ".") return writeIntoVault(app, bytes, fileName, overwrite);

  if (!(await app.vault.adapter.exists(dir))) {
    await app.vault.adapter.mkdir(dir);
  }

  const base = fileName.replace(/\.docx$/i, "");
  let path = normalizePath(`${dir}/${base}.docx`);
  if (!overwrite) {
    let index = 1;
    while (app.vault.getAbstractFileByPath(path)) {
      path = normalizePath(`${dir}/${base} (${index++}).docx`);
    }
  }

  const existed = await app.vault.adapter.exists(path);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await app.vault.adapter.writeBinary(path, buffer as ArrayBuffer);
  return { path, overwrote: existed };
}

function withDocxExtension(path: string): string {
  return path.toLowerCase().endsWith(".docx") ? path : `${path}.docx`;
}

/** 是否为本地绝对路径（盘符或 UNC 共享路径） */
function isAbsoluteFolder(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

/** 写入本地磁盘目录（目录不存在时递归创建；overwrite=false 时重名自动加序号） */
function writeToLocalFolder(bytes: Uint8Array, fileName: string, folder: string, overwrite = false): SaveResult {
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) throw new Error("当前环境不支持写入本地文件（仅桌面端可用）");

  const fs = nodeRequire("fs");
  const path = nodeRequire("path");

  fs.mkdirSync(folder, { recursive: true });

  const base = fileName.replace(/\.docx$/i, "");
  let target = path.join(folder, `${base}.docx`);
  if (!overwrite) {
    let index = 1;
    while (fs.existsSync(target)) {
      target = path.join(folder, `${base} (${index++}).docx`);
    }
  }

  const existed = fs.existsSync(target);
  fs.writeFileSync(target, bytes);
  return { path: target, overwrote: existed };
}

/** 去掉 Windows/macOS 文件名中的非法字符 */
function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "未命名.docx";
}
