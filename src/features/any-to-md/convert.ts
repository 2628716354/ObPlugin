/**
 * 文件 → Markdown：用当前选中的转换器把结果写到源文件同目录。
 *
 * 转换器的加载由它自己负责（anydoc 懒加载并缓存 `.node`，docling 每次起子进程），
 * 这里只做路径换算、写出与提示。
 *
 * 失败一律就地提示（带原始错误信息）并返回空串，调用方不需要再 try/catch。
 */
import { Notice, type App, type PluginManifest, type TFile } from "obsidian";
import { errorMessage } from "../../core/errors";
import { folderOfVaultPath, joinVaultPath } from "../file-ops/paths";
import { supportsPath, type Converter } from "./converters";
import { markdownTargetName } from "./platform";
import { installedRuntime } from "./runtime";

/** 功能宿主：FeatureHost 与插件实例都满足（只要 app 与 manifest） */
export interface ConverterHost {
  app: App;
  manifest: PluginManifest;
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
 * 把文件转成 Markdown，写到**同目录同名 .md**（已存在则加 (1)、(2)）。
 * 成功返回 Markdown 文本；失败返回空串（提示已经在里面弹过）。
 */
export async function convertFile(
  host: ConverterHost,
  file: TFile,
  converter: Converter,
): Promise<string> {
  if (!supportsPath(converter, file.path)) {
    new Notice(`AnyToMd：${converter.name} 不支持 ${file.name} 的格式`);
    return "";
  }

  const runtime = installedRuntime(host.app, host.manifest, converter.id);
  if (!runtime) {
    new Notice(`AnyToMd：${converter.name} 尚未安装，请在设置里下载`);
    return "";
  }

  const source = absoluteVaultPath(host.app, file.path);
  if (!source) {
    new Notice("无法读取源文件路径（仅桌面端可用）");
    return "";
  }

  const progress = new Notice(`正在转换 ${file.name}…`, 0);
  try {
    const markdown = await converter.run(source, runtime);
    // 空结果不落盘：docling 这类 CLI 万一改成写文件，stdout 会是空的，静默生成空 md 更难排查
    if (!markdown.trim()) {
      throw new Error(`${converter.name} 没有返回任何内容`);
    }

    const folder = folderOfVaultPath(file.path);
    const targetName = markdownTargetName(
      siblingNames(host.app, folder),
      file.name,
      caseInsensitiveFs(),
    );
    const target = joinVaultPath(folder, targetName);

    progress.setMessage(`正在写入 ${targetName}…`);
    await host.app.vault.adapter.write(target, markdown);

    progress.hide();
    new Notice(`已转换为 ${targetName}`, 5000);
    return markdown;
  } catch (error) {
    const message = errorMessage(error);
    progress.hide();
    // 扫描版 PDF 本地没有 OCR，先给结论，再把原始错误留在同一条提示里便于排查
    new Notice(
      /ocr/i.test(message)
        ? `转换失败：${file.name} 不支持扫描件（本地无 OCR）：${message}`
        : `转换失败：${message}`,
      12000,
    );
    return "";
  }
}
