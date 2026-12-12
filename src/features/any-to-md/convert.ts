/**
 * 文件 → Markdown：路径换算、跑转换器、把结果写到源文件同目录。
 *
 * 转换器的加载由它自己负责（anydoc 懒加载并缓存 `.node`，docling 每次起子进程），
 * 这里只做「能不能转 → 跑一遍 → 写出去」三段，谁先谁后由 `pipeline.ts` 决定。
 * 失败一律抛错（消息是给用户看的原话），由上层决定拼成 Notice 还是继续试下一个转换器。
 */
import { type App, type PluginManifest, type TFile } from "obsidian";
import { errorMessage } from "../../core/errors";
import { folderOfVaultPath, joinVaultPath } from "../file-ops/paths";
import { supportsPath, type Converter, type InstalledRuntime } from "./converters";
import { isAnyToMdOutput, markdownTargetName, withMarker } from "./platform";
import { installedRuntime } from "./runtime";

/** 功能宿主：FeatureHost 与插件实例都满足（只要 app 与 manifest） */
export interface ConverterHost {
  app: App;
  manifest: PluginManifest;
}

/** 一次转换的落地参数：磁盘绝对路径 + 装好的运行时 */
export interface PreparedConversion {
  source: string;
  runtime: InstalledRuntime;
}

/** Vault 相对路径 → 磁盘绝对路径（移动端 / 非文件系统适配器返回 null） */
function absoluteVaultPath(app: App, vaultPath: string): string | null {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  const base = typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
  if (!base) return null;
  return `${base.replace(/[\\/]+$/, "")}/${vaultPath}`;
}

/** Windows / macOS 默认大小写不敏感，避免 `A.md` 与 `a.md` 撞名 */
function caseInsensitiveFs(): boolean {
  return process.platform !== "linux";
}

/** 同目录下已有文件名：用于 `名字.md` → `名字 (1).md` 的避让 */
function siblingNames(app: App, folder: string): Set<string> {
  const names = new Set<string>();
  for (const file of app.vault.getFiles()) {
    if (folderOfVaultPath(file.path) === folder) names.add(file.name);
  }
  return names;
}

/**
 * 检查这个转换器能不能转这个文件；不能转时抛错（文案直接给用户看）。
 * 三个前置条件：格式受支持、运行时已安装、能拿到磁盘绝对路径。
 */
export function prepareConversion(
  host: ConverterHost,
  file: TFile,
  converter: Converter,
): PreparedConversion {
  if (!supportsPath(converter, file.path)) {
    throw new Error(`${converter.name} 不支持 ${file.name} 的格式`);
  }

  const runtime = installedRuntime(host.app, host.manifest, converter.id);
  if (!runtime) {
    throw new Error(`${converter.name} 尚未安装，请在设置里下载`);
  }

  const source = absoluteVaultPath(host.app, file.path);
  if (!source) {
    throw new Error("无法读取源文件路径（仅桌面端可用）");
  }

  return { source, runtime };
}

/** 用某个转换器转一次，返回 Markdown 文本（不落盘）；失败抛错 */
export async function convertToMarkdown(
  host: ConverterHost,
  file: TFile,
  converter: Converter,
): Promise<string> {
  const { source, runtime } = prepareConversion(host, file, converter);
  const markdown = await converter.run(source, runtime);
  // 空结果不落盘：docling 这类 CLI 万一改成写文件，stdout 会是空的，静默生成空 md 更难排查
  if (!markdown.trim()) {
    throw new Error(`${converter.name} 没有返回任何内容`);
  }
  return markdown;
}

/** 写出的 Markdown：文件名 + Vault 相对路径（AI 修复要原地覆盖同一份，必须拿到路径） */
export interface WrittenMarkdown {
  name: string;
  path: string;
}

/**
 * 把 Markdown 写到源文件同目录。
 *
 * 同名文件如果是 AnyToMd 之前生成的（带头部标记），直接原地更新；否则按 `(1)(2)` 避让。
 * 原地更新的意义：同一份源文件始终对应同一份 md，不会越转越多，也不会出现
 * 「改了 (3) 但用户打开的是最老的那份，看起来毫无变化」。
 */
export async function writeConversionMarkdown(
  host: ConverterHost,
  file: TFile,
  markdown: string,
): Promise<WrittenMarkdown> {
  const folder = folderOfVaultPath(file.path);
  const adapter = host.app.vault.adapter;
  const baseName = markdownTargetName(new Set(), file.name, caseInsensitiveFs());
  const basePath = joinVaultPath(folder, baseName);

  if (await isOwnOutput(host.app, basePath)) {
    await adapter.write(basePath, withMarker(markdown, file.name));
    return { name: baseName, path: basePath };
  }

  const targetName = markdownTargetName(
    siblingNames(host.app, folder),
    file.name,
    caseInsensitiveFs(),
  );
  const targetPath = joinVaultPath(folder, targetName);
  await adapter.write(targetPath, withMarker(markdown, file.name));
  return { name: targetName, path: targetPath };
}

/** 目标文件已存在且带 AnyToMd 标记 → 可以安全覆盖 */
async function isOwnOutput(app: ConverterHost["app"], path: string): Promise<boolean> {
  const adapter = app.vault.adapter;
  try {
    if (!(await adapter.exists(path))) return false;
    return isAnyToMdOutput(await adapter.read(path));
  } catch {
    return false;
  }
}

/** 转换失败文案：扫描版 PDF 本地没有 OCR，先给结论再把原始错误留在同一条提示里 */
export function conversionErrorText(error: unknown): string {
  const message = errorMessage(error);
  return /ocr/i.test(message) ? `不支持扫描件（本地无 OCR）：${message}` : message;
}

/**
 * 用 AI 修复结果覆盖**已经写过**的那份文件（保留头部标记）。
 * 「先落盘原文、再原地升级」是刻意的：AI 修复失败时磁盘上一定留着可用的原始转换结果，
 * 用户也不用在一堆 `(1)(2)` 里猜哪份是修过的。
 */
export async function overwriteConversionMarkdown(
  host: ConverterHost,
  target: WrittenMarkdown,
  sourceName: string,
  markdown: string,
): Promise<void> {
  await host.app.vault.adapter.write(target.path, withMarker(markdown, sourceName));
}
