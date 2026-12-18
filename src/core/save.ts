/**
 * 【保存层】
 * 三种落盘方式：Vault 内目录、桌面端本地绝对路径、系统原生「另存为」对话框。
 * 拿不到原生对话框时降级为写入 Vault 根目录，保证功能可用。
 *
 * 分成两步：`prepareSaveExport` 先定位置（会弹系统对话框），`writeSavePlan` 再写字节。
 * 拆开是为了让「另存为」对话框立刻出现 —— 渲染（解析 + 图片转 base64）可能要好几秒，
 * 放在对话框之前会让用户觉得点了没反应。
 */
import { App, normalizePath } from "obsidian";
import { errorMessage } from "./errors";
import { getNodeRequire } from "./node";
import { ensureVaultFolder } from "./vault-fs";

import { Notice } from "./ui/notice";
interface ElectronDialog {
  showSaveDialogSync?: (window: unknown, options: Record<string, unknown>) => string | undefined;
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

/** 已定好的写入位置：Vault 路径或本地绝对路径 */
export interface SavePlan {
  path: string;
  /** true = 写 Vault（adapter），false = 写本地磁盘 */
  vault: boolean;
  /** 目标已存在（写入后算「已覆盖」） */
  overwrote: boolean;
}

/* ============================ 第一步：定位置 ============================ */

export interface SaveExportOptions {
  /** 不带扩展名的默认文件名（会 sanitize 并自动补扩展名） */
  fileName: string;
  /** 导出目录：空/未配置 → 弹系统另存为；Vault 相对或本地绝对 → 直接写入 */
  folder?: string;
  overwrite?: boolean;
  /** 不带点的扩展名，如 "docx" / "pdf" */
  extension: string;
  /** 对话框过滤器名称，如 "Word 文档" / "PDF 文档" */
  filterName: string;
  /** 对话框标题，缺省用「导出为 <filterName>」 */
  title?: string;
}

/**
 * 决定这次要写到哪：配置了目录就直接算路径，否则弹系统「另存为」。
 * 返回 null 表示用户取消；拿不到对话框时降级写 Vault 根目录（会提示一次）。
 */
export async function prepareSaveExport(
  app: App,
  options: SaveExportOptions,
): Promise<SavePlan | null> {
  const folder = (options.folder ?? "").trim();
  const fileName = sanitizeFileName(withExtension(options.fileName, `.${options.extension}`));
  const overwrite = options.overwrite ?? false;

  if (folder) {
    return isAbsoluteFolder(folder)
      ? prepareLocalFolderPlan(fileName, folder, overwrite)
      : prepareVaultPlan(app, fileName, folder.replace(/^\/+|\/+$/g, ""), overwrite);
  }

  const dialog = getElectronDialog();
  if (dialog?.showSaveDialogSync) {
    let target: string | undefined;
    let dialogFailed = false;

    try {
      target = dialog.showSaveDialogSync(undefined, {
        title: options.title ?? `导出为 ${options.filterName}`,
        defaultPath: fileName,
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
      return { path: outputPath, vault: false, overwrote: Boolean(fs.existsSync(outputPath)) };
    }
  }

  new Notice("未能调起系统保存对话框，已改为保存到 Vault 根目录");
  return prepareVaultPlan(app, fileName, "", overwrite);
}

/** Vault 内（dir 为 "" 表示根目录）：overwrite=false 时跳过已存在的名字 */
function prepareVaultPlan(
  app: App,
  fileName: string,
  dir: string,
  overwrite: boolean,
): SavePlan {
  const { base, ext } = splitName(fileName);
  const join = (name: string) => normalizePath(dir === "." || !dir ? name : `${dir}/${name}`);

  let path = join(`${base}${ext}`);
  if (!overwrite) {
    let index = 1;
    while (app.vault.getAbstractFileByPath(path)) {
      path = join(`${base} (${index++})${ext}`);
    }
  }

  return { path, vault: true, overwrote: Boolean(app.vault.getAbstractFileByPath(path)) };
}

/** 本地磁盘目录：overwrite=false 时跳过已存在的文件名 */
function prepareLocalFolderPlan(fileName: string, folder: string, overwrite: boolean): SavePlan {
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) throw new Error("当前环境不支持写入本地文件（仅桌面端可用）");

  const fs = nodeRequire("fs");
  const path = nodeRequire("path");
  const { base, ext } = splitName(fileName);

  let target = path.join(folder, `${base}${ext}`);
  if (!overwrite) {
    let index = 1;
    while (fs.existsSync(target)) {
      target = path.join(folder, `${base} (${index++})${ext}`);
    }
  }

  return { path: target, vault: false, overwrote: fs.existsSync(target) };
}

/* ============================ 第二步：写字节 ============================ */

/** 只拷贝 Uint8Array 自身覆盖的字节区间，避免把底层更大的 ArrayBuffer 写进去 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** 按已定位置写入；目录不存在会逐级创建 */
export async function writeSavePlan(
  app: App,
  plan: SavePlan,
  bytes: Uint8Array,
): Promise<SaveResult> {
  if (!plan.vault) {
    const nodeRequire = getNodeRequire();
    if (!nodeRequire) throw new Error("当前环境不支持写入本地文件（仅桌面端可用）");
    const fs = nodeRequire("fs");
    const path = nodeRequire("path");
    const dir = path.dirname(plan.path);
    try {
      // 目录已存在就不 mkdir：对盘符根目录（如 E:\）调 mkdir 会直接 EPERM，
      // 用户把导出目录填成 E:\ 时会误以为没有写权限
      if (!fs.existsSync(dir)) await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(plan.path, bytes);
    } catch (error) {
      throw new Error(`写入 ${plan.path} 失败：${errorMessage(error)}`);
    }
    return { path: plan.path, overwrote: plan.overwrote };
  }

  const dir = plan.path.includes("/") ? plan.path.slice(0, plan.path.lastIndexOf("/")) : "";
  if (dir && !(await app.vault.adapter.exists(dir))) {
    await ensureVaultFolder(app, dir);
  }
  await app.vault.adapter.writeBinary(plan.path, toArrayBuffer(bytes));
  return { path: plan.path, overwrote: plan.overwrote };
}

/* ============================ 路径模板 ============================ */

/** 模板变量上下文；时间可注入，便于单测 */
export interface PathTemplateContext {
  /** 笔记名（可带扩展名，模板里会自动去掉） */
  fileName?: string;
  vaultName?: string;
  now?: Date;
}

/**
 * 字面替换：不用 `String.replace(search, replacement)`。
 * 后者会把替换串里的 `$&`、`$$`、`$1` 当成特殊模式，替换路径或带 `$$` 数学公式的正文时会被吞掉。
 */
export function replaceAllLiteral(text: string, search: string, replacement: string): string {
  if (!search) return text;
  return text.split(search).join(replacement);
}

/**
 * 把 {{fileName}} / {{date}} 等模板变量替换成实际值，未知变量原样保留。
 *
 * 支持：fileName / vaultName / date / time / datetime / timestamp /
 * year / month / day / hour / minute / second。
 * 例：`导出/{{year}}/{{month}}`、`{{fileName}}-{{date}}`。
 */
export function resolvePathVariables(
  template: string,
  context: PathTemplateContext = {},
): string {
  const source = String(template ?? "");
  if (!source.includes("{{")) return source;

  const now = context.now ?? new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const values: Record<string, string> = {
    fileName: String(context.fileName ?? "").replace(/\.[^/.]+$/, "").replace(/[/\\]/g, ""),
    vaultName: String(context.vaultName ?? "").replace(/[/\\]/g, ""),
    date,
    time,
    datetime: `${date}-${time}`,
    timestamp: String(now.getTime()),
    year: String(now.getFullYear()),
    month: pad(now.getMonth() + 1),
    day: pad(now.getDate()),
    hour: pad(now.getHours()),
    minute: pad(now.getMinutes()),
    second: pad(now.getSeconds()),
  };

  let result = source;
  for (const [key, value] of Object.entries(values)) {
    result = replaceAllLiteral(result, `{{${key}}}`, value);
  }
  return result;
}

/* ============================ 小工具（导出供单元测试覆盖） ============================ */

export function withExtension(path: string, ext: string): string {
  return path.toLowerCase().endsWith(ext) ? path : `${path}${ext}`;
}

/** 拆出主名与扩展名（无扩展名时 ext 为空串） */
export function splitName(fileName: string): { base: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? { base: fileName.slice(0, dot), ext: fileName.slice(dot) } : { base: fileName, ext: "" };
}

/** 常见 Unix/macOS 绝对目录前缀；不在此列的 /xxx 一律按 Vault 相对路径处理 */
const UNIX_ABS_PREFIX = /^\/(?:Users|home|Volumes|mnt|var|tmp|private|opt)\//i;

/** 是否为本地绝对路径（Windows 盘符 / UNC / Unix 主目录） */
export function isAbsoluteFolder(value: string): boolean {
  if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\")) return true;
  // 只认 /Users/...、/home/... 这类明确的多级路径，避免把 Windows 用户常写的
  // 「/导出/DOCX」（前导斜杠的 Vault 相对路径）当成磁盘根路径。
  return UNIX_ABS_PREFIX.test(value);
}

/** 去掉 Windows/macOS 文件名中的非法字符 */
export function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").trim() || "未命名";
}
