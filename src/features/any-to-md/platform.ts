/**
 * AnyToMd 的纯逻辑：平台映射、下载地址、支持格式、目标文件名。
 *
 * 转换器是 firecrawl/anydoc 发布的**单文件 N-API 原生模块**（不需要 Node / npm 依赖、
 * 不需要子进程），所以这里只回答「该下哪个文件、放到哪、哪些格式能转」，
 * 不碰 obsidian / Node / Electron，可单测。
 */
import { nextAvailableName, splitName } from "../file-ops/paths";

/** GitHub Release 资产根地址（版本号前要补 v） */
const ANYDOC_RELEASE_BASE = "https://github.com/firecrawl/anydoc/releases/download";

/** Release 查询接口：读 `tag_name` 得到最新版本号 */
const ANYDOC_RELEASE_API = "https://api.github.com/repos/firecrawl/anydoc/releases/latest";

/** 接口不可达时兜底使用的版本号（已确认该版本存在全部平台资产） */
export const ANYDOC_FALLBACK_VERSION = "0.2.5";

/** anydoc 支持的扩展名（小写、不含点） */
export const SUPPORTED_EXTENSIONS = [
  "doc",
  "docx",
  "docm",
  "ppt",
  "pps",
  "pot",
  "pptx",
  "pptm",
  "ppsx",
  "ppsm",
  "xls",
  "xlsx",
  "xlsm",
  "xlsb",
  "odt",
  "ods",
  "odp",
  "rtf",
  "epub",
  "csv",
  "pdf",
] as const;

/**
 * 把 `process.platform` / `process.arch` 映射成 Release 资产名。
 * 没有对应资产（如 Windows ARM、32 位）时返回 null，调用方按「当前平台不支持」处理。
 */
export function anydocAssetName(platform: string, arch: string): string | null {
  if (platform === "win32") return arch === "x64" ? "anydoc.win32-x64-msvc.node" : null;
  if (platform === "darwin") {
    if (arch === "arm64") return "anydoc.darwin-arm64.node";
    if (arch === "x64") return "anydoc.darwin-x64.node";
    return null;
  }
  if (platform === "linux") {
    if (arch === "x64") return "anydoc.linux-x64-gnu.node";
    if (arch === "arm64") return "anydoc.linux-arm64-gnu.node";
  }
  return null;
}

/** 最新版本的 Release 查询地址 */
export function anydocReleaseApi(): string {
  return ANYDOC_RELEASE_API;
}

/** 资产下载地址；version 传 `0.2.5` 或 `v0.2.5` 都可以 */
export function anydocDownloadUrl(version: string, asset: string): string {
  return `${ANYDOC_RELEASE_BASE}/v${version.trim().replace(/^v/i, "")}/${asset}`;
}

/** 资产名 → npm 平台包名：`anydoc.win32-x64-msvc.node` → `@firecrawl/anydoc-win32-x64-msvc` */
export function anydocPackageName(asset: string): string {
  return `@firecrawl/${asset.replace(/^anydoc\./i, "anydoc-").replace(/\.node$/i, "")}`;
}

/**
 * 按速度排序的下载源。
 *
 * GitHub Release 资产在国内常年 30KB/s 级别（8MB 要爬四五分钟），而同一份二进制
 * 也在 npm 平台包里，jsDelivr / unpkg 直连通常能到 1MB/s 以上。所以顺序是
 * jsDelivr → unpkg → GitHub 官方；前者失败会由 `downloadFromMirrors` 依次回退。
 */
export function anydocMirrorUrls(version: string, asset: string): string[] {
  const pinned = version.trim().replace(/^v/i, "");
  const pkg = anydocPackageName(asset);
  return [
    `https://cdn.jsdelivr.net/npm/${pkg}@${pinned}/${asset}`,
    `https://unpkg.com/${pkg}@${pinned}/${asset}`,
    anydocDownloadUrl(pinned, asset),
  ];
}

/** Release 标签 → 版本号（`v0.2.5` → `0.2.5`）；认不出数字版本时返回空串 */
export function anydocVersionFromTag(tag: unknown): string {
  if (typeof tag !== "string") return "";
  const text = tag.trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+/.test(text) ? text : "";
}

/** 路径或文件名里的扩展名（小写、不含点；没有扩展名返回空串） */
export function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** 是否 anydoc 能转的格式（`.PDF` 这类大小写混写也认） */
export function isConvertiblePath(path: string): boolean {
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(extensionOf(path));
}

/**
 * 源文件名 → 目标 Markdown 文件名：`报告.docx` → `报告.md`，
 * 同目录已有同名时依次 `报告 (1).md`、`报告 (2).md`（不覆盖已有文件）。
 */
export function markdownTargetName(
  existing: ReadonlySet<string>,
  sourceName: string,
  caseInsensitive = false,
): string {
  const { base } = splitName(sourceName);
  return nextAvailableName(existing, `${base}.md`, caseInsensitive);
}
