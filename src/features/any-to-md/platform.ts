/**
 * AnyToMd 的纯逻辑：anydoc 的平台映射、下载地址、目标文件名，以及几个通用路径工具。
 *
 * 转换器本身的元数据（说明 / 支持格式 / 自检 / 转换）在 `converters.ts` 里按 id 组织；
 * 这里保留 anydoc 的那一套常量与映射，不碰 obsidian / Node / Electron，可单测。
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
export function versionFromTag(tag: unknown): string {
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

/**
 * 路径是否属于给定扩展名清单（`.PDF` 这类大小写混写也认）。
 * 扩展名清单由转换器提供（见 `converters.ts`），这里只做判断。
 */
export function isConvertiblePath(path: string, extensions: readonly string[]): boolean {
  return extensions.includes(extensionOf(path));
}

/** 用 / 拼接并去掉多余的重复分隔符（Windows 下 Node 也认 /） */
export function joinPath(...parts: string[]): string {
  return parts
    .map((part, index) =>
      index === 0
        ? part.replace(/[\\/]+$/, "")
        : part.replace(/^[\\/]+/, "").replace(/[\\/]+$/, ""),
    )
    .filter((part) => part.length > 0)
    .join("/");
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

/** 生成文件头部的标记前缀（Obsidian 阅读视图里不可见，纯注释） */
const ANY_TO_MD_MARKER = "<!-- anytomd";

/** 头部标记：写明来源文件，也是"这份 md 归 AnyToMd 管、可以原地更新"的凭据 */
export function anyToMdMarker(sourceName: string): string {
  return `${ANY_TO_MD_MARKER} · 源文件：${sourceName} -->`;
}

/** 给写出的 Markdown 加头标记 */
export function withMarker(markdown: string, sourceName: string): string {
  return `${anyToMdMarker(sourceName)}\n\n${markdown}`;
}

/**
 * 判断文件内容是不是 AnyToMd 之前生成的。
 * 是的话下次转换直接原地更新，不再越堆越多 `(1)(2)`，用户也不会打开旧文件误以为"没变化"。
 */
export function isAnyToMdOutput(text: string): boolean {
  return text.trimStart().startsWith(ANY_TO_MD_MARKER);
}
