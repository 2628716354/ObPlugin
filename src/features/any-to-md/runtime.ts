/**
 * AnyToMd 转换器运行时的安装 / 卸载（仅桌面端）。
 *
 * 两种转换器落盘方式不同，但对外接口一致（按 id 工作）：
 * - **anydoc**：单个 `.node` 原生模块，下到 `<运行时根目录>/anydoc` 直接 `require` 即可；
 * - **docling**：压缩包（Windows 是 zip、其它平台 tar.gz），解到
 *   `<运行时根目录>/docling/<版本目录>/`，再 `spawn` 里面的 `docling-rs(.exe)`。
 *
 * 每个安装目录各有一份 `version.txt`（两行：版本号 + 实际文件相对路径）——「是否已安装」
 * 以它为准，这样卸载时删不掉被占用的文件也还能把状态改回「未安装」；重装一律换新文件名
 * / 新目录，避免 Windows 锁住正在使用的文件导致 EBUSY。
 *
 * 下载复用 ACP 运行时同一套分块下载器（带进度、重定向、取消），这里只负责定位目录、
 * 查版本、解压、落盘与清 require 缓存。
 */
import { unzipSync } from "fflate";
import { requestUrl, type App, type PluginManifest } from "obsidian";
import { errorMessage } from "../../core/errors";
import { getNodeRequire } from "../../core/node";
import { migrateDirectoryOnce, runtimeRoot } from "../../core/runtime-root";
import { versionUpdateState } from "../../core/settings/update";
import { downloadFromMirrors, type DownloadProgress } from "../wiki/runtime/download";
import { extractArchive, isSafeArchiveEntry } from "../wiki/runtime/node";
import { nodeApi } from "../../core/node-api";
import {
  converterById,
  doclingArchiveFormat,
  doclingExecutableName,
  doclingWorkingDir,
  pickExecutable,
  type Converter,
  type ConverterId,
  type InstalledRuntime,
} from "./converters";
import {
  DOCLING_MODELS_RELEASE_API,
  doclingLayoutModelPath,
  doclingModelUrl,
  doclingModelsDir,
  planModelDownloads,
  selectModelAssets,
} from "./docling-models";
import { joinPath } from "./platform";

/** 运行时状态：已安装 / 未安装 / 当前平台不支持 */
export type ConverterState = "installed" | "missing" | "unsupported";

export interface ConverterStatus {
  state: ConverterState;
  /** 已安装的版本号（未安装或不支持时为空串） */
  version: string;
  /** 可直接显示的文案：未安装 / 已安装 v2.100.1 / 当前平台不支持 */
  detail: string;
}

export interface ConverterInstallOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

/** 需要 `resolve` / `cache` 的 require（`getNodeRequire()` 的返回值类型里没有这两个成员） */
type NodeRequireWithCache = ((id: string) => any) & {
  resolve(id: string): string;
  cache: Record<string, unknown>;
};

interface DirEntry {
  name: string;
  isDirectory(): boolean;
}

/** 本文件用到的 fs 子集 */
interface NodeFs {
  existsSync(path: string): boolean;
  readdirSync(path: string): string[];
  readdirSync(path: string, options: { withFileTypes: true }): DirEntry[];
  readFileSync(path: string, encoding: string): string;
  statSync(path: string): { size: number };
  cpSync?(from: string, to: string, options: { recursive: boolean }): void;
  promises: {
    mkdir(path: string, options: { recursive: boolean }): Promise<unknown>;
    rename(from: string, to: string): Promise<void>;
    rm(path: string, options: { force?: boolean; recursive?: boolean }): Promise<void>;
    writeFile(path: string, data: string, encoding: string): Promise<void>;
  };
}

/** 当前平台对应的资产名；不支持时返回 null */
function assetFor(converter: Converter, version: string): string | null {
  return converter.assetName(process.platform, process.arch, version);
}

/** Vault 在磁盘上的绝对路径（移动端 / 非文件系统适配器返回空串） */
function vaultBasePath(app: App): string {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  return typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
}

/**
 * 安装目录：统一放在运行时根目录的子目录下（Windows 上是
 * `D:\.obplugin\anydoc` 与 `D:\.obplugin\docling`），旧版本的
 * `<插件目录>/bin/<转换器>` 首次解析时整体搬过来。
 */
export function converterInstallDir(
  app: App,
  manifest: PluginManifest,
  converter: Converter,
): string | null {
  const legacy = legacyInstallDir(app, manifest, converter.dirName);
  const root = runtimeRoot();
  if (!root) return legacy;

  const next = joinPath(root, converter.dirName);
  if (legacy) migrateDirectoryOnce(legacy, next);
  return next;
}

/** 旧版本安装位置：插件目录下的 bin/<转换器> */
function legacyInstallDir(app: App, manifest: PluginManifest, dirName: string): string | null {
  const base = vaultBasePath(app);
  const configDir = app.vault.configDir || ".obsidian";
  if (!base || !configDir) return null;
  return joinPath(base, configDir, "plugins", manifest.id, "bin", dirName);
}

function exists(fs: NodeFs, path: string): boolean {
  try {
    return fs.existsSync(path);
  } catch {
    return false;
  }
}

/**
 * 版本标记 `version.txt`：第一行版本号，第二行实际文件的相对路径。
 * 重装会换新文件（旧文件可能被 Windows 锁着删不掉），所以要记下来才知道该加载哪个。
 */
interface InstallMarker {
  version: string;
  file: string;
}

/** 读版本标记；读不到返回 null（同时作为「是否已安装」的标记） */
function readMarker(dir: string, fs: NodeFs): InstallMarker | null {
  try {
    const lines = fs
      .readFileSync(joinPath(dir, "version.txt"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());
    const version = lines[0] ?? "";
    if (!version) return null;
    return { version, file: lines[1] ?? "" };
  } catch {
    return null;
  }
}

/** 写版本标记（两行：版本号 + 文件相对路径） */
async function writeMarker(fs: NodeFs, dir: string, marker: InstallMarker): Promise<void> {
  await fs.promises.writeFile(
    joinPath(dir, "version.txt"),
    `${marker.version}\n${marker.file}`,
    "utf8",
  );
}

/** 递归列出目录下的文件（相对路径、用 / 分隔），层数有上限防止异常目录结构 */
function listFilesRelative(dir: string, fs: NodeFs, depth = 4): string[] {
  const files: string[] = [];
  const walk = (current: string, prefix: string, level: number): void => {
    if (level > depth) return;
    let entries: DirEntry[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(joinPath(current, entry.name), rel, level + 1);
      } else {
        files.push(rel);
      }
    }
  };
  walk(dir, "", 0);
  return files;
}

/**
 * 标记丢失 / 文件名对不上时的兜底：直接扫目录里现成的文件。
 * anydoc 认顶层 `.node`（升级残留也能用），docling 认压缩包里解出来的可执行文件。
 */
function discoverFile(dir: string, converter: Converter, fs: NodeFs): string | null {
  if (converter.archive === "none") {
    try {
      return fs.readdirSync(dir).find((entry) => entry.toLowerCase().endsWith(".node")) ?? null;
    } catch {
      return null;
    }
  }
  return pickExecutable(listFilesRelative(dir, fs), process.platform);
}

function unsupportedStatus(): ConverterStatus {
  return {
    state: "unsupported",
    version: "",
    detail: "当前平台不支持（仅桌面端 Windows x64 / macOS / Linux 可用）",
  };
}

/** 转换器状态；不抛错，移动端 / 无资产平台直接是「不支持」 */
export function converterStatus(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
): ConverterStatus {
  const converter = converterById(id);
  const require = getNodeRequire();
  const dir = converterInstallDir(app, manifest, converter);
  if (!assetFor(converter, converter.fallbackVersion) || !dir || !require) {
    return unsupportedStatus();
  }

  try {
    const fs = require("fs") as NodeFs;
    // 「已安装」以 version.txt 为准：卸载时删不掉被占用的文件，只能删这个标记
    const marker = readMarker(dir, fs);
    if (!marker) return { state: "missing", version: "", detail: "未安装" };

    const expected = marker.file ? joinPath(dir, marker.file) : "";
    if (!(expected && exists(fs, expected)) && !discoverFile(dir, converter, fs)) {
      return { state: "missing", version: "", detail: "未安装" };
    }

    return { state: "installed", version: marker.version, detail: `已安装 v${marker.version}` };
  } catch {
    return { state: "missing", version: "", detail: "未安装" };
  }
}

/** 已安装的运行时（转换 / 自检要用）；未安装或平台不支持返回 null */
export function installedRuntime(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
): InstalledRuntime | null {
  const converter = converterById(id);
  const require = getNodeRequire();
  const dir = converterInstallDir(app, manifest, converter);
  if (!require || !dir) return null;

  const fs = require("fs") as NodeFs;
  const marker = readMarker(dir, fs);
  if (marker?.file && exists(fs, joinPath(dir, marker.file))) {
    return { dir, version: marker.version, file: marker.file };
  }

  const found = discoverFile(dir, converter, fs);
  if (!found) return null;
  return { dir, version: marker?.version ?? "", file: found };
}

/** 最新版本号：接口不可达时用兜底常量，不因为查不到版本就装不了 */
export async function latestConverterVersion(converter: Converter): Promise<string> {
  try {
    const response = await requestUrl({
      url: converter.releaseApi,
      headers: { Accept: "application/vnd.github+json" },
    });
    const tag = (response.json as { tag_name?: unknown } | null | undefined)?.tag_name;
    return converter.versionFromTag(tag) || converter.fallbackVersion;
  } catch {
    return converter.fallbackVersion;
  }
}

/** 检查更新的结果：已装版本 / 最新版本 / 是否该升级 */
export interface ConverterUpdateInfo {
  current: string;
  latest: string;
  hasUpdate: boolean;
}

/**
 * 检查转换器是否有新版本：已装版本取 `version.txt` 第一行，最新版本查 GitHub Release。
 * 查询失败不会抛错（回退到兜底版本），所以结论最多是「已是最新」，不会误报要升级。
 */
export async function checkConverterUpdate(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
): Promise<ConverterUpdateInfo> {
  const current = converterStatus(app, manifest, id).version;
  const latest = await latestConverterVersion(converterById(id));
  return { current, latest, hasUpdate: versionUpdateState(current, latest) === "update" };
}

/**
 * 自检：anydoc 用一小段 CSV 试转、docling 用 `--version` / `--help`。
 * 返回可直接展示的文案；失败时抛出带原始 message 的错误（由调用方提示）。
 */
export async function testConverter(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
): Promise<string> {
  const runtime = installedRuntime(app, manifest, id);
  if (!runtime) throw new Error("转换器尚未安装，请先下载");
  return converterById(id).test(runtime);
}

/** PDF 模型的安装状态：`ready` 以 `<可执行文件目录>/.models/layout_heron.onnx` 是否存在为准 */
export interface DoclingModelsStatus {
  ready: boolean;
  /** 模型目录（`<可执行文件目录>/.models`）；转换器未安装或非桌面端为 null */
  dir: string | null;
}

/** docling 的 PDF 模型状态；不抛错，未安装 / 移动端一律「未就绪」 */
export function doclingModelsStatus(
  app: App,
  manifest: PluginManifest,
  converter: Converter,
): DoclingModelsStatus {
  const require = getNodeRequire();
  const runtime = installedRuntime(app, manifest, converter.id);
  if (!require || !runtime) return { ready: false, dir: null };

  const workingDir = doclingWorkingDir(runtime);
  const dir = doclingModelsDir(workingDir);
  try {
    const fs = require("fs") as NodeFs;
    return { ready: fs.existsSync(doclingLayoutModelPath(workingDir)), dir };
  } catch {
    return { ready: false, dir };
  }
}

export interface DoclingModelsInstallOptions {
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

export interface DoclingModelsResult {
  /** 模型目录（`<可执行文件目录>/.models`） */
  dir: string;
  /** 清单里所有文件的总字节 */
  totalBytes: number;
  /** 已存在、本次跳过的字节 */
  skippedBytes: number;
  /** 本次实际下载的文件数 */
  downloaded: number;
}

/** 同时下载的文件数：每个文件各占一条连接，比串行快，又不至于把句柄打满 */
const DOCLING_MODELS_CONCURRENCY = 3;

/** 文件存在且大小一致才算「已就绪」；体积未知（接口没给 size）时存在即算 */
function hasModelFile(fs: NodeFs, path: string, size: number): boolean {
  try {
    const stat = fs.statSync(path);
    return size > 0 ? stat.size === size : true;
  } catch {
    return false;
  }
}

/** 取 `models-v1` 的资产清单；失败抛出可直接展示的错误（GitHub 不可达 / 限速） */
async function fetchModelsRelease(): Promise<unknown> {
  try {
    const response = await requestUrl({
      url: DOCLING_MODELS_RELEASE_API,
      headers: { Accept: "application/vnd.github+json" },
    });
    return response.json;
  } catch (error) {
    throw new Error(`获取 PDF 模型清单失败（GitHub 接口不可达或已限速）：${errorMessage(error)}`);
  }
}

/**
 * 下载 docling 的 PDF 模型到当前安装目录的 `.models/`。
 *
 * 只下 PDF 必需的那几个文件（见 `docling-models.ts`）；已存在且大小一致的文件跳过，
 * 所以中途失败后重试只补缺的。并发 {@link DOCLING_MODELS_CONCURRENCY} 个文件，
 * 进度回调汇总所有已下载字节 / 总字节。
 */
export async function installDoclingModels(
  app: App,
  manifest: PluginManifest,
  options: DoclingModelsInstallOptions = {},
): Promise<DoclingModelsResult> {
  const require = getNodeRequire();
  if (!require) throw new Error("仅桌面端支持下载 PDF 模型");

  const converter = converterById("docling");
  const runtime = installedRuntime(app, manifest, converter.id);
  if (!runtime) throw new Error("请先下载 docling.rs 转换器，再下载 PDF 模型");

  const fs = require("fs") as NodeFs;
  const workingDir = doclingWorkingDir(runtime);
  const modelsDir = doclingModelsDir(workingDir);
  await fs.promises.mkdir(modelsDir, { recursive: true });

  const assets = selectModelAssets(await fetchModelsRelease());
  if (assets.length === 0) {
    throw new Error("模型清单里没有找到 PDF 所需文件，请稍后重试");
  }

  const plan = planModelDownloads(assets, (target, size) =>
    hasModelFile(fs, joinPath(modelsDir, target), size),
  );
  const pending = plan.items.filter((item) => !item.skip);
  const result: DoclingModelsResult = {
    dir: modelsDir,
    totalBytes: plan.totalBytes,
    skippedBytes: plan.skippedBytes,
    downloaded: pending.length,
  };

  // 清单里没有待下载的：说明已经齐了，直接返回
  if (pending.length === 0) {
    options.onProgress?.({ loaded: plan.totalBytes, total: plan.totalBytes });
    return result;
  }

  // 目标子目录（tableformer/）先建好，下载循环里不再处理目录
  for (const item of plan.items) {
    const slash = item.target.lastIndexOf("/");
    if (slash > 0) {
      await fs.promises.mkdir(joinPath(modelsDir, item.target.slice(0, slash)), { recursive: true });
    }
  }

  // 每个文件的已下载字节：汇总时加上「已跳过文件的字节」，进度条从真实位置开始
  const perFile = new Map<string, number>();
  const report = (): void => {
    let loaded = plan.skippedBytes;
    for (const value of perFile.values()) loaded += value;
    options.onProgress?.({ loaded, total: plan.totalBytes });
  };

  // 内部再套一个 controller：任一文件失败就中止其余在跑的，避免白下几百 MB
  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", forwardAbort, { once: true });

  const queue = [...pending];
  // 第一个失败原因（闭包里赋值，用对象装避免 TS 把变量收窄成 null）
  const state: { failure: Error | null } = { failure: null };
  report();

  const worker = async (): Promise<void> => {
    for (;;) {
      if (state.failure || controller.signal.aborted) return;
      const item = queue.shift();
      if (!item) return;

      const target = joinPath(modelsDir, item.target);
      // 临时文件带 `.download` 后缀：失败 / 取消时删掉它，绝不让半截文件被当成已就绪
      const temp = `${target}.download`;
      try {
        await downloadFromMirrors([doclingModelUrl(item.name)], temp, {
          signal: controller.signal,
          onProgress: (progress) => {
            perFile.set(item.target, progress.loaded);
            report();
          },
        });
        await fs.promises.rm(target, { force: true }).catch(() => undefined);
        await fs.promises.rename(temp, target);
        perFile.set(item.target, item.size);
        report();
      } catch (error) {
        perFile.set(item.target, 0);
        report();
        await fs.promises.rm(temp, { force: true }).catch(() => undefined);
        // 只留第一个真实原因：后面因中止而报的「已取消下载」不能覆盖它
        if (!state.failure) {
          state.failure = error instanceof Error ? error : new Error(String(error));
        }
        controller.abort();
        return;
      }
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(DOCLING_MODELS_CONCURRENCY, queue.length) }, () => worker()),
    );
  } finally {
    options.signal?.removeEventListener("abort", forwardAbort);
  }

  if (state.failure) throw state.failure;
  if (options.signal?.aborted) throw new Error("已取消下载");

  // 其余文件都成功了但没有标志文件：上游清单变了，模型仍不可用，如实报错
  if (!hasModelFile(fs, doclingLayoutModelPath(workingDir), 0)) {
    throw new Error("模型下载完成，但缺少 layout_heron.onnx，PDF 版面分析仍不可用");
  }

  return result;
}

/** 把旧安装目录里的 `.models` 复制到新目录（best-effort：失败只是要重下，不阻断安装） */
function copyModelsDir(fs: NodeFs, fromWorkingDir: string, toWorkingDir: string): void {
  if (!fromWorkingDir || fromWorkingDir === toWorkingDir) return;
  const source = doclingModelsDir(fromWorkingDir);
  const target = doclingModelsDir(toWorkingDir);
  try {
    if (!fs.existsSync(source) || fs.existsSync(target)) return;
    fs.cpSync?.(source, target, { recursive: true });
  } catch {
    /* 复制失败就当作没有模型，用户重新点「下载 PDF 模型」即可 */
  }
}

/** 解压压缩包到 dest：zip 走 fflate，tar.gz 复用 ACP 运行时那套（系统 tar） */
function extractToDirectory(archivePath: string, dest: string, format: "zip" | "tar.gz"): void {
  const node = nodeApi();
  if (!node) throw new Error("仅桌面端支持解压运行时");

  if (format === "tar.gz") {
    extractArchive(node, archivePath, dest, format);
    return;
  }

  const entries = unzipSync(node.fs.readFileSync(archivePath));
  for (const [name, data] of Object.entries(entries)) {
    if (name.startsWith("__MACOSX/") || name.endsWith("/")) continue;
    // 条目名来自外部下载的压缩包：必须是 dest 内的相对路径，否则能写到任意位置（Zip Slip）
    if (!isSafeArchiveEntry(name)) {
      throw new Error(`压缩包包含不安全的路径，已中止解压：${name}`);
    }
    const target = node.path.join(dest, name);
    node.fs.mkdirSync(node.path.dirname(target), { recursive: true });
    node.fs.writeFileSync(target, data);
    if (!name.endsWith(".exe")) node.fs.chmodSync?.(target, 0o755);
  }
}

/** 安装成功后清掉同目录下其它旧文件（Windows 上仍被占用的删不掉，留着下次再清） */
async function cleanupPrevious(fs: NodeFs, dir: string, keep: ReadonlySet<string>): Promise<void> {
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (keep.has(entry)) continue;
      await fs.promises
        .rm(joinPath(dir, entry), { force: true, recursive: true })
        .catch(() => undefined);
    }
  } catch {
    /* 目录读不到不影响本次安装 */
  }
}

/** 下载并解压 docling 的压缩包，返回可执行文件的相对路径 */
async function installArchive(
  fs: NodeFs,
  converter: Converter,
  dir: string,
  version: string,
  asset: string,
  options: ConverterInstallOptions,
  previousWorkingDir: string | null,
): Promise<string> {
  const format = doclingArchiveFormat(asset);
  if (!format) throw new Error(`无法识别的压缩包格式：${asset}`);

  // 每次装到全新的版本目录：旧目录可能被 Windows 锁着，覆盖必然失败
  const folder = `${asset.replace(/\.(zip|tar\.gz)$/i, "")}-${Date.now()}`;
  const extractDir = joinPath(dir, folder);
  const archivePath = joinPath(extractDir, asset);
  await fs.promises.mkdir(extractDir, { recursive: true });

  await downloadFromMirrors(converter.downloadUrls(version, asset), archivePath, {
    onProgress: options.onProgress,
    signal: options.signal,
  });

  extractToDirectory(archivePath, extractDir, format);
  await fs.promises.rm(archivePath, { force: true }).catch(() => undefined);

  const executable = pickExecutable(listFilesRelative(extractDir, fs), process.platform);
  if (!executable) {
    throw new Error(`压缩包里没有找到 ${doclingExecutableName(process.platform)}`);
  }

  // 重装会换到新目录：把旧目录里的 .models 搬过来，用户不用重下几百 MB（失败忽略）
  const slash = executable.lastIndexOf("/");
  const newWorkingDir = slash > 0 ? joinPath(extractDir, executable.slice(0, slash)) : extractDir;
  if (previousWorkingDir) copyModelsDir(fs, previousWorkingDir, newWorkingDir);

  // 标记指向解压目录里的可执行文件；写完标记再清旧目录，避免中途失败留下「有标记但文件没了」
  await writeMarker(fs, dir, { version, file: `${folder}/${executable}` });
  await cleanupPrevious(fs, dir, new Set([folder, "version.txt"]));
  return `${folder}/${executable}`;
}

/**
 * 下载并安装转换器。
 * 先下到临时文件 / 临时目录，成功后才写版本标记，避免中途失败留下半截运行时。
 */
export async function installConverter(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
  options: ConverterInstallOptions = {},
): Promise<ConverterStatus> {
  const converter = converterById(id);
  if (!assetFor(converter, converter.fallbackVersion)) throw new Error(unsupportedStatus().detail);

  const require = getNodeRequire() as NodeRequireWithCache | null;
  if (!require) throw new Error("仅桌面端支持下载转换器");

  const dir = converterInstallDir(app, manifest, converter);
  if (!dir) throw new Error("无法定位插件目录，未能安装转换器");

  const fs = require("fs") as NodeFs;
  await fs.promises.mkdir(dir, { recursive: true });

  const version = await latestConverterVersion(converter);
  // 资产名可能带版本号（docling），所以要用真实版本再算一次
  const asset = assetFor(converter, version);
  if (!asset) throw new Error(unsupportedStatus().detail);

  if (converter.archive === "archive") {
    // 重装前先记下旧的可执行目录：里面有用户已下载的 .models，装完要搬到新目录
    const previous = installedRuntime(app, manifest, converter.id);
    const previousWorkingDir = previous ? doclingWorkingDir(previous) : null;
    await installArchive(fs, converter, dir, version, asset, options, previousWorkingDir);
    return converterStatus(app, manifest, converter.id);
  }

  // 文件名带时间戳：重装时不能覆盖正在被 Obsidian 加载的旧 .node（Windows 会 EBUSY），
  // 只能换一个新名字，再让 version.txt 指向它
  const fileName = `${asset.replace(/\.node$/i, "")}-v${version}-${Date.now()}.node`;
  const target = joinPath(dir, fileName);
  const temp = `${target}.download`;
  await downloadFromMirrors(converter.downloadUrls(version, asset), temp, {
    onProgress: options.onProgress,
    signal: options.signal,
  });
  await fs.promises.rename(temp, target);
  await writeMarker(fs, dir, { version, file: fileName });
  await cleanupPrevious(fs, dir, new Set([fileName, "version.txt"]));

  // 重装后必须丢掉旧模块，否则下次转换还在用上一次加载进内存的那份
  clearRequireCache(require, target);
  return converterStatus(app, manifest, converter.id);
}

/** 移除整个安装目录（含运行时文件与 version.txt） */
export async function uninstallConverter(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
): Promise<void> {
  const require = getNodeRequire() as NodeRequireWithCache | null;
  if (!require) return;

  const converter = converterById(id);
  const dir = converterInstallDir(app, manifest, converter);
  if (!dir) return;

  const runtime = installedRuntime(app, manifest, converter.id);
  if (runtime && converter.archive === "none") {
    clearRequireCache(require, joinPath(runtime.dir, runtime.file));
  }

  const fs = require("fs") as NodeFs;
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch {
    // Windows 上正在使用的文件删不掉：先删版本标记，让状态回到「未安装」，
    // 残留文件由下一次安装或重启后清理
    await fs.promises.rm(joinPath(dir, "version.txt"), { force: true }).catch(() => undefined);
  }
}

/** 在系统文件管理器里打开安装目录；还没下载时给出明确提示 */
export function openConverterDirectory(
  app: App,
  manifest: PluginManifest,
  id: ConverterId,
): Promise<void> {
  const require = getNodeRequire();
  if (!require) return Promise.reject(new Error("仅桌面端支持"));

  const dir = converterInstallDir(app, manifest, converterById(id));
  if (!dir) return Promise.reject(new Error("无法获取安装目录"));

  const fs = require("fs") as NodeFs;
  if (!fs.existsSync(dir)) return Promise.reject(new Error("安装目录不存在，请先下载转换器"));

  const platform = (require("os") as { platform(): string }).platform();
  const command = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";
  // explorer.exe 对混用 / 的路径会当成无效路径，直接落到「文档」；统一换成反斜杠
  const target = platform === "win32" ? dir.replace(/\//g, "\\") : dir;

  return new Promise((resolve, reject) => {
    const child = (
      require("child_process") as {
        spawn(
          cmd: string,
          args: string[],
          options: { cwd: string },
        ): { on(event: string, cb: (...args: unknown[]) => void): void };
      }
    ).spawn(command, [target], { cwd: target });
    child.on("error", (...args) => reject(args[0] as Error));
    // 文件管理器是常驻进程，spawn 成功即视为已打开
    child.on("spawn", () => resolve());
  });
}

/** 清掉 Node 对该文件的 require 缓存（文件不存在时 resolve 会抛错，忽略即可） */
function clearRequireCache(require: NodeRequireWithCache, file: string): void {
  try {
    delete require.cache[require.resolve(file)];
  } catch {
    /* 尚未安装或 resolve 失败：没有缓存可清 */
  }
}
