/**
 * AnyToMd 的「转换器」层：每个转换器一份元数据（名称 / 说明 / 支持格式 / 平台资产 /
 * 下载地址 / 版本查询）加两个最小运行时动作（转换、自检）。
 *
 * 目前两个：
 * - **anydoc**：firecrawl/anydoc 的单文件 N-API 原生模块，进程内 `require` 调用，不需要子进程；
 * - **docling**：docling-project/docling.rs 的命令行程序，解压后 `spawn` 调用
 *   （markitdown-rs 上游没有 Windows 包，暂不接入）。
 *
 * 元数据部分不依赖 obsidian / DOM，可直接单测；`run` / `test` 只在桌面端会被调用，
 * 内部一律经 `getNodeRequire()` 守卫。
 */
import { errorMessage } from "../../core/errors";
import { getNodeRequire } from "../../core/node";
import { doclingLayoutModelPath } from "./docling-models";
import {
  ANYDOC_FALLBACK_VERSION,
  SUPPORTED_EXTENSIONS,
  anydocAssetName,
  anydocMirrorUrls,
  anydocReleaseApi,
  isConvertiblePath,
  joinPath,
  versionFromTag,
} from "./platform";

/** 转换器 id */
export type ConverterId = "anydoc" | "docling";

/** 已安装的转换器：安装目录 + 版本号 + 实际文件（相对安装目录，可能带一层子目录） */
export interface InstalledRuntime {
  dir: string;
  version: string;
  file: string;
}

/** 转换器怎么落盘：原生模块直接单个文件，命令行版本要先解压 */
export type ConverterArchive = "none" | "archive";

export interface Converter {
  id: ConverterId;
  /** 显示名 */
  name: string;
  /** 一行说明（语言 / 特点） */
  desc: string;
  /** 能转的扩展名（小写、不含点） */
  extensions: readonly string[];
  /** 运行时根目录下的子目录名 */
  dirName: string;
  /** Release 接口不可达时兜底的版本号 */
  fallbackVersion: string;
  /** 最新版本查询接口 */
  releaseApi: string;
  archive: ConverterArchive;
  /** 平台 + 架构 → Release 资产名；没有对应资产的平台返回 null */
  assetName(platform: string, arch: string, version: string): string | null;
  /** 资产下载地址（按顺序回退，第一个最优先） */
  downloadUrls(version: string, asset: string): string[];
  /** Release 标签 → 版本号；认不出数字版本时返回空串 */
  versionFromTag(tag: unknown): string;
  /** 把文件转成 Markdown 文本 */
  run(inputAbsPath: string, runtime: InstalledRuntime): Promise<string>;
  /** 自检：成功返回可直接展示的一句文案，不可用时抛错 */
  test(runtime: InstalledRuntime): Promise<string>;
}

/* ---------------------------------------------------------------- docling */

/** docling.rs 的 Release 资产根地址（版本号前要补 v） */
const DOCLING_RELEASE_BASE = "https://github.com/docling-project/docling.rs/releases/download";

/** Release 查询接口：读 `tag_name` 得到最新版本号 */
const DOCLING_RELEASE_API = "https://api.github.com/repos/docling-project/docling.rs/releases/latest";

/** 接口不可达时兜底使用的版本号（已确认该版本存在各平台资产） */
export const DOCLING_FALLBACK_VERSION = "2.100.1";

/**
 * docling.rs 支持的扩展名。
 * 只列 README 明确支持、且在 Obsidian 文件列表里可能出现的格式：docling 走的是
 * PDF / OOXML / HTML 这一套现代格式，旧二进制格式（doc / ppt / xls）、ODF、RTF、
 * EPUB 都不在其中，宁可不显示菜单项也不要点了才报错。
 */
export const DOCLING_EXTENSIONS = [
  "docx",
  "pptx",
  "xlsx",
  "pdf",
  "html",
  "htm",
  "csv",
] as const;

/** 去掉版本号前导 v，避免拼出 `vv2.100.1` */
function pinned(version: string): string {
  return version.trim().replace(/^v/i, "");
}

/** 平台 + 架构 → Rust 目标三元组与压缩包后缀；不支持时返回 null */
function doclingTarget(
  platform: string,
  arch: string,
): { target: string; ext: "zip" | "tar.gz" } | null {
  if (platform === "win32") {
    return arch === "x64" ? { target: "x86_64-pc-windows-msvc", ext: "zip" } : null;
  }
  if (platform === "darwin") {
    return arch === "arm64" ? { target: "aarch64-apple-darwin", ext: "tar.gz" } : null;
  }
  if (platform === "linux") {
    if (arch === "x64") return { target: "x86_64-unknown-linux-gnu", ext: "tar.gz" };
    if (arch === "arm64") return { target: "aarch64-unknown-linux-gnu", ext: "tar.gz" };
  }
  return null;
}

/**
 * docling.rs 的资产名：`docling-rs-v2.100.1-x86_64-pc-windows-msvc.zip`。
 * 没有对应资产的平台（s390x、Intel mac、Windows ARM/32 位）返回 null。
 */
export function doclingAssetName(
  platform: string,
  arch: string,
  version: string = DOCLING_FALLBACK_VERSION,
): string | null {
  const found = doclingTarget(platform, arch);
  if (!found) return null;
  return `docling-rs-v${pinned(version)}-${found.target}.${found.ext}`;
}

/** docling.rs 的资产下载地址 */
export function doclingDownloadUrl(version: string, asset: string): string {
  return `${DOCLING_RELEASE_BASE}/v${pinned(version)}/${asset}`;
}

/** 资产名 → 压缩包类型；认不出返回 null */
export function doclingArchiveFormat(asset: string): "zip" | "tar.gz" | null {
  const lower = asset.toLowerCase();
  if (lower.endsWith(".tar.gz")) return "tar.gz";
  if (lower.endsWith(".zip")) return "zip";
  return null;
}

/** docling.rs 的可执行文件名（只有 Windows 带 .exe） */
export function doclingExecutableName(platform: string): string {
  return platform === "win32" ? "docling-rs.exe" : "docling-rs";
}

/**
 * 在解压出来的条目里找可执行文件：返回**层级最浅**的同名文件（相对路径，用 / 分隔）。
 * 压缩包可能把可执行文件放在一层版本目录里，也可能直接放在根上。
 */
export function pickExecutable(entries: readonly string[], platform: string): string | null {
  const name = doclingExecutableName(platform).toLowerCase();
  let best: string | null = null;
  let bestDepth = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    const parts = entry.split("/").filter((part) => part.length > 0);
    if (parts.length === 0) continue;
    if (parts[parts.length - 1].toLowerCase() !== name) continue;
    if (parts.length < bestDepth) {
      best = parts.join("/");
      bestDepth = parts.length;
    }
  }
  return best;
}

/* ------------------------------------------------------------- 运行时动作 */

/** anydoc 原生模块里用到的那部分接口 */
interface AnydocModule {
  toMarkdown(path: string): Promise<string>;
  toMarkdownBytes?(bytes: Uint8Array, format: string): unknown;
}

/** 需要 `resolve` / `cache` 的 require（`getNodeRequire()` 的返回值类型里没有这两个成员） */
type NodeRequireWithCache = ((id: string) => any) & {
  resolve(id: string): string;
  cache: Record<string, unknown>;
};

/** 已加载的 anydoc 模块：stamp 变了（重装过）就重新 require */
const moduleCache = new Map<string, { stamp: string; api: AnydocModule }>();

/** 文件的 mtime + 大小，用作「是不是同一份文件」的判据 */
function fileStamp(require: (id: string) => any, file: string): string {
  try {
    const stat = require("fs").statSync(file) as { mtimeMs: number; size: number };
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "";
  }
}

/** 懒加载并缓存 anydoc 模块；拿不到 Node / 文件不存在时抛错（由调用方提示） */
function loadAnydocModule(nodePath: string): AnydocModule {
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

  const api = require(nodePath) as AnydocModule;
  moduleCache.set(nodePath, { stamp, api });
  return api;
}

/** 子进程执行结果 */
interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 子进程输出流（Node 的 Readable 子集） */
interface ChildStream {
  on(event: string, handler: (chunk: unknown) => void): void;
  setEncoding?(encoding: string): void;
}

/** docling.rs 单次转换最多等 300 秒（装了 PDF 版面模型后，十几页的 PDF 在 CPU 上要跑几分钟） */
const DOCLING_TIMEOUT_MS = 300_000;

/** `--version` / `--help` 这类自检命令最多等 20 秒 */
const DOCLING_PROBE_TIMEOUT_MS = 20_000;

/** stderr 尾部：报错时把最后一段拼进 message，方便用户直接看出原因 */
function tail(text: string, limit = 400): string {
  const trimmed = (text ?? "").trim();
  return trimmed.length > limit ? `…${trimmed.slice(-limit)}` : trimmed;
}

/** 输出里的第一行非空文本 */
function firstLine(text: string): string {
  return (text ?? "").split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "";
}

/**
 * 跑一个子进程并收集 stdout / stderr。
 * `windowsHide: true` 避免 Windows 上闪黑框；超时会 kill 掉子进程并抛出明确错误。
 */
function runProcess(
  file: string,
  args: string[],
  timeoutMs: number,
  cwd?: string,
): Promise<ProcessResult> {
  const require = getNodeRequire();
  if (!require) return Promise.reject(new Error("仅桌面端支持转换"));

  const { spawn } = require("child_process") as {
    spawn(
      command: string,
      args: string[],
      options: { windowsHide: boolean; cwd?: string },
    ): {
      stdout?: ChildStream;
      stderr?: ChildStream;
      on(event: string, handler: (...args: unknown[]) => void): void;
      kill(): void;
    };
  };

  return new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(file, args, cwd ? { windowsHide: true, cwd } : { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    // 按字符串收：setEncoding 由 Node 的 StringDecoder 处理跨 chunk 的多字节字符，
    // 中文 Markdown 不会在块边界被截成乱码
    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    // 超时立刻 reject 再 kill：只 kill 不 reject 的话，子进程万一不退出就会一直卡住
    const timer = setTimeout(() => {
      fail(new Error(`docling.rs 执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
      try {
        child.kill();
      } catch {
        /* 进程已退出 */
      }
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (...args) => fail(args[0] as Error));
    child.on("close", (...args) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: typeof args[0] === "number" ? args[0] : -1, stdout, stderr });
    });
  });
}

/** docling.rs 的可执行文件绝对路径 */
function doclingExecutable(runtime: InstalledRuntime): string {
  return joinPath(runtime.dir, runtime.file);
}

/** 可执行文件所在目录：作为子进程 cwd，exe 若带同目录资源 / DLL 也能找到 */
export function doclingWorkingDir(runtime: InstalledRuntime): string {
  const executable = doclingExecutable(runtime);
  const slash = executable.lastIndexOf("/");
  return slash > 0 ? executable.slice(0, slash) : runtime.dir;
}

/** anydoc：把绝对路径交给原生模块的 `toMarkdown` */
async function runAnydoc(inputAbsPath: string, runtime: InstalledRuntime): Promise<string> {
  const api = loadAnydocModule(joinPath(runtime.dir, runtime.file));
  return api.toMarkdown(inputAbsPath);
}

/** docling：`docling-rs <文件>` 把 Markdown 打到 stdout */
async function runDocling(inputAbsPath: string, runtime: InstalledRuntime): Promise<string> {
  // PDF 的排版分析要 ONNX 模型（layout_heron 等，几百 MB，不随插件下载）：
  // 没有模型时退回「只用 PDF 自带文字层」，数字版 PDF 照样能转，扫描件才需要模型
  const baseArgs: string[] = [];
  const isPdf = /\.pdf$/i.test(inputAbsPath);
  const withModel = isPdf && hasDoclingLayoutModel(runtime);
  if (isPdf && !withModel) baseArgs.push("--text-layer-only");
  // strict：更干净的 Markdown；compact-tables：表格不补空格对齐，避免整行被撑爆
  baseArgs.push("--strict", "--compact-tables");

  const run = (extra: string[]): Promise<ProcessResult> =>
    runProcess(
      doclingExecutable(runtime),
      [inputAbsPath, ...extra, ...baseArgs],
      DOCLING_TIMEOUT_MS,
      doclingWorkingDir(runtime),
    );

  let result = await run([]);

  // ONNX 版面分析偶尔会因内存被掐死（bad allocation / 0xC0000409）：
  // 先原样重试一次；还崩就退化成按页批处理，把内存峰值摊小
  if (result.code !== 0 && withModel && looksLikeDoclingMemoryCrash(result.stdout, result.stderr)) {
    result = await run([]);
    if (result.code !== 0 && looksLikeDoclingMemoryCrash(result.stdout, result.stderr)) {
      return runDoclingByPages(inputAbsPath, runtime, run);
    }
  }

  if (result.code !== 0) {
    // stderr 不能吞：退出码之外把尾部原因一并给用户，否则只能看到「失败了」
    const detail = tail(result.stderr) || tail(result.stdout);
    const missingModels = /model not found|needs the ONNX models|layout_heron/i.test(detail);
    throw new Error(
      missingModels
        ? "docling.rs 缺少 PDF 模型（扫描件才需要）：在设置 → AnyToMd 里点「下载 PDF 模型」后重试"
        : detail
          ? `docling.rs 退出码 ${result.code}：${detail}`
          : `docling.rs 退出码 ${result.code}`,
    );
  }
  return result.stdout;
}

/**
 * 内存崩掉的判据（ONNX Runtime 的报错原样出现在 stderr 里）。
 * Windows 上进程还可能是 3221226505（0xC0000409）这种「异常退出」。
 */
export function looksLikeDoclingMemoryCrash(stdout: string, stderr: string): boolean {
  const detail = `${stdout}\n${stderr}`;
  return /bad allocation|memory allocation of .* failed|onnxruntime::|ReorderOutput|ExecuteKernel/i.test(
    detail,
  );
}

/** 每批转换多少页：4 页在实测里几秒跑完，内存峰值也低 */
const DOCLING_PAGES_PER_BATCH = 4;

/** 分页兜底：按 `--pages A-B` 一批批转，某批还崩就退回逐页；拼起来顺序天然是对的 */
async function runDoclingByPages(
  inputAbsPath: string,
  runtime: InstalledRuntime,
  run: (extra: string[]) => Promise<ProcessResult>,
): Promise<string> {
  const pages = pdfPageCount(inputAbsPath);
  if (!pages || pages < 2) {
    throw new Error(
      "docling.rs 版面分析内存不足，且无法读出 PDF 页数。可在设置里关掉 PDF 模型（退回文字层），或换更小的文件重试",
    );
  }

  const parts: string[] = [];
  const failure: string[] = [];

  for (let start = 1; start <= pages; start += DOCLING_PAGES_PER_BATCH) {
    const end = Math.min(start + DOCLING_PAGES_PER_BATCH - 1, pages);
    const batch = await run(["--pages", `${start}-${end}`]);
    if (batch.code === 0 && batch.stdout.trim()) {
      parts.push(batch.stdout.trim());
      continue;
    }

    // 这一批还是崩：逐页跑，单页都跑不了才真正失败
    for (let page = start; page <= end; page += 1) {
      const single = await run(["--pages", `${page}-${page}`]);
      if (single.code !== 0 || !single.stdout.trim()) {
        failure.push(tail(single.stderr) || tail(single.stdout) || `第 ${page} 页转换失败`);
        break;
      }
      parts.push(single.stdout.trim());
    }
    if (failure.length > 0) break;
  }

  if (failure.length > 0) {
    throw new Error(
      `docling.rs 版面分析内存不足（分页重试仍失败）：${failure[0]}。可在设置里关掉 PDF 模型（退回文字层）后重试`,
    );
  }
  if (parts.length === 0) {
    throw new Error("docling.rs 没有返回任何内容（分页重试后仍为空）");
  }
  return parts.join("\n\n");
}

/** PDF 页数：读 trailer 附近的 `/Count`，读不到就数 `/Type /Page` 出现次数 */
export function pdfPageCount(path: string): number | null {
  const require = getNodeRequire();
  if (!require) return null;
  try {
    const fs = require("fs") as { readFileSync(path: string, encoding: string): string };
    const text = fs.readFileSync(path, "latin1");
    const declared = text.match(/\/Type\s*\/Pages\b[\s\S]{0,300}?\/Count\s+(\d+)/);
    if (declared) return Number.parseInt(declared[1], 10) || null;
    const loose = text.match(/\/Type\s*\/Page[^s]/g);
    return loose ? loose.length : null;
  } catch {
    return null;
  }
}

/** 安装目录里有没有版面模型（决定 PDF 走不走 text-layer-only） */
function hasDoclingLayoutModel(runtime: InstalledRuntime): boolean {
  const require = getNodeRequire();
  if (!require) return false;
  const fs = require("fs") as { existsSync(path: string): boolean };
  try {
    return fs.existsSync(doclingLayoutModelPath(doclingWorkingDir(runtime)));
  } catch {
    return false;
  }
}

/** anydoc 自检：用一小段 CSV 试转一次，确认这个 .node 真的能用 */
async function testAnydoc(runtime: InstalledRuntime): Promise<string> {
  const api = loadAnydocModule(joinPath(runtime.dir, runtime.file));
  if (typeof api.toMarkdownBytes !== "function") {
    throw new Error("转换器缺少 toMarkdownBytes 接口");
  }

  try {
    const result = await api.toMarkdownBytes(new TextEncoder().encode("a,b\n1,2"), "csv");
    const text = typeof result === "string" ? result : new TextDecoder().decode(result as Uint8Array);
    if (!text.includes("a") || !text.includes("1")) {
      throw new Error(`转换结果不符合预期：${text.slice(0, 80)}`);
    }
  } catch (error) {
    throw new Error(`转换失败：${errorMessage(error)}`);
  }

  return `转换正常（${runtime.version || "版本未知"}）`;
}

/** docling 自检：先 `--version`，返回非 0 再试 `--help` */
async function testDocling(runtime: InstalledRuntime): Promise<string> {
  const exe = doclingExecutable(runtime);
  const cwd = doclingWorkingDir(runtime);
  const version = await runProcess(exe, ["--version"], DOCLING_PROBE_TIMEOUT_MS, cwd);
  if (version.code === 0) {
    return `可执行正常（${firstLine(version.stdout) || `v${runtime.version}`}）`;
  }

  const help = await runProcess(exe, ["--help"], DOCLING_PROBE_TIMEOUT_MS, cwd);
  if (help.code === 0) {
    return `可执行正常（${firstLine(help.stdout) || `v${runtime.version}`}）`;
  }

  const detail = tail(version.stderr) || tail(help.stderr) || tail(help.stdout);
  throw new Error(
    detail
      ? `docling.rs 启动失败（退出码 ${version.code}）：${detail}`
      : `docling.rs 启动失败（--version / --help 都返回非 0）`,
  );
}

/* ---------------------------------------------------------------- 清单 */

export const CONVERTERS: Record<ConverterId, Converter> = {
  anydoc: {
    id: "anydoc",
    name: "anydoc",
    desc: "单文件原生模块（Rust），进程内转换、无需子进程",
    extensions: SUPPORTED_EXTENSIONS,
    dirName: "anydoc",
    fallbackVersion: ANYDOC_FALLBACK_VERSION,
    releaseApi: anydocReleaseApi(),
    archive: "none",
    // anydoc 的资产名不带版本号，第三个参数忽略
    assetName: (platform, arch) => anydocAssetName(platform, arch),
    downloadUrls: anydocMirrorUrls,
    versionFromTag,
    run: runAnydoc,
    test: testAnydoc,
  },
  docling: {
    id: "docling",
    name: "docling.rs",
    desc: "命令行程序（Rust），子进程调用、安装包约 25MB",
    extensions: DOCLING_EXTENSIONS,
    dirName: "docling",
    fallbackVersion: DOCLING_FALLBACK_VERSION,
    releaseApi: DOCLING_RELEASE_API,
    archive: "archive",
    assetName: (platform, arch, version) => doclingAssetName(platform, arch, version),
    // 目前只有 GitHub 官方源（体积大、镜像少），失败时也只需要报一次错
    downloadUrls: (version, asset) => [doclingDownloadUrl(version, asset)],
    versionFromTag,
    run: runDocling,
    test: testDocling,
  },
};

/** 全部转换器（顺序即设置面板里的行顺序，anydoc 为默认） */
export function converterList(): Converter[] {
  return [CONVERTERS.anydoc, CONVERTERS.docling];
}

/** 设置里的转换器值 → 合法 id；缺省或非法值一律回退 anydoc */
export function normalizeConverterId(value: unknown): ConverterId {
  return value === "docling" ? "docling" : "anydoc";
}

/** 按设置值取转换器（非法值回退 anydoc） */
export function converterById(value: unknown): Converter {
  return CONVERTERS[normalizeConverterId(value)];
}

/**
 * 设置里的转换器列表 → 合法 id 列表。
 * 去重、丢掉认不出的值，并按 `converterList()` 的固定顺序排列 ——
 * 界面上勾选的先后不影响转换顺序，用户看到什么顺序就按什么顺序试。
 * 一个合法值都没有时（旧配置 / 手改坏了）回退到单个 anydoc。
 */
export function normalizeConverterIds(value: unknown): ConverterId[] {
  const input = Array.isArray(value) ? value : [];
  const picked = new Set<ConverterId>();
  for (const item of input) {
    if (item === "anydoc" || item === "docling") picked.add(item);
  }
  if (picked.size === 0) picked.add("anydoc");
  return converterList()
    .map((converter) => converter.id)
    .filter((id) => picked.has(id));
}

/** 设置里勾选的转换器对象列表（顺序同 `normalizeConverterIds`） */
export function selectedConverters(value: unknown): Converter[] {
  return normalizeConverterIds(value).map((id) => CONVERTERS[id]);
}

/** 路径是否属于该转换器支持的格式 */
export function supportsPath(converter: Converter, path: string): boolean {
  return isConvertiblePath(path, converter.extensions);
}
