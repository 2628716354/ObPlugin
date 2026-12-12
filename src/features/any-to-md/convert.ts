/**
 * 文件 → Markdown：调 anydoc 原生模块，把结果写到源文件同目录。
 *
 * 转换器是懒加载的：第一次转换才 require 那个 8MB 的 .node，之后缓存在内存里。
 * 重装 / 替换过 .node 后 mtime 会变，这里按 mtime + 大小重新加载，不会用到旧模块。
 *
 * 失败一律就地提示（带原始错误信息）并返回空串，调用方不需要再 try/catch。
 */
import { Notice, type App, type PluginManifest, type TFile } from "obsidian";
import { errorMessage } from "../../core/errors";
import { getNodeRequire } from "../../core/node";
import { folderOfVaultPath, joinVaultPath } from "../file-ops/paths";
import { isConvertiblePath, markdownTargetName } from "./platform";
import { anydocNodePath } from "./runtime";

/** 功能宿主：FeatureHost 与插件实例都满足（只要 app 与 manifest） */
export interface AnyDocHost {
  app: App;
  manifest: PluginManifest;
}

/** anydoc 原生模块里用到的那部分接口 */
interface AnyDocModule {
  toMarkdown(path: string): Promise<string>;
}

/** 需要 `resolve` / `cache` 的 require（`getNodeRequire()` 的返回值类型里没有这两个成员） */
type NodeRequireWithCache = ((id: string) => any) & {
  resolve(id: string): string;
  cache: Record<string, unknown>;
};

/** 已加载的模块：stamp 变了（重装过）就重新 require */
const moduleCache = new Map<string, { stamp: string; api: AnyDocModule }>();

/** 文件的 mtime + 大小，用作「是不是同一份文件」的判据 */
function fileStamp(require: (id: string) => any, file: string): string {
  try {
    const stat = require("fs").statSync(file) as { mtimeMs: number; size: number };
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "";
  }
}

/** 懒加载并缓存转换器；拿不到 Node / 文件不存在时抛错（由调用方提示） */
function loadModule(nodePath: string): AnyDocModule {
  const require = getNodeRequire() as NodeRequireWithCache | null;
  if (!require) throw new Error("仅桌面端支持转换");

  const stamp = fileStamp(require, nodePath);
  const cached = moduleCache.get(nodePath);
  if (cached && stamp && cached.stamp === stamp) return cached.api;

  // 文件被替换过：先丢掉 Node 的 require 缓存，重新加载新的 .node
  try {
    delete require.cache[require.resolve(nodePath)];
  } catch {
    /* 文件不存在时 resolve 会抛错，交给下面的 require 报真实错误 */
  }

  const api = require(nodePath) as AnyDocModule;
  moduleCache.set(nodePath, { stamp, api });
  return api;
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
 * 把任意受支持的文件转成 Markdown，写到**同目录同名 .md**（已存在则加 (1)、(2)）。
 * 成功返回 Markdown 文本；失败返回空串（提示已经在里面弹过）。
 */
export async function convertFile(host: AnyDocHost, file: TFile): Promise<string> {
  if (!isConvertiblePath(file.path)) {
    new Notice(`AnyToMd：不支持 ${file.name} 的格式`);
    return "";
  }

  const nodePath = anydocNodePath(host.app, host.manifest);
  if (!nodePath) {
    new Notice("AnyToMd 仅桌面端可用");
    return "";
  }

  const source = absoluteVaultPath(host.app, file.path);
  if (!source) {
    new Notice("无法读取源文件路径（仅桌面端可用）");
    return "";
  }

  const progress = new Notice(`正在转换 ${file.name}…`, 0);
  try {
    const api = loadModule(nodePath);
    const markdown = await api.toMarkdown(source);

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
