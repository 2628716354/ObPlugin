/**
 * 【图片解析层】
 * 负责把笔记里的图片链接解析成 Vault 内的 TFile，并用 Obsidian 的 vault.readBinary
 * 读取二进制（兼容沙箱，禁止直接用 Node fs 读本地文件）。
 *
 * 解析顺序（宁可多试几种，也不能出现红叉）：
 *   ① metadataCache.getFirstLinkpathDest —— Obsidian 官方链接解析
 *   ② 当作 Vault 根路径直接查
 *   ③ 相对当前笔记所在目录
 *   ④ 全库按文件名兜底（同名时优先同目录、其次层级最浅）
 */
import { App, TFile, normalizePath } from "obsidian";
import { readImageMeta, type ImageMeta } from "./meta";
import { errorMessage } from "../../../core/errors";

export interface ResolvedImage {
  file: TFile;
  /** 图片二进制，供 DOCX ImageRun / PDF data URI 使用 */
  bytes: Uint8Array;
  meta: ImageMeta;
}

export interface ImageLookup {
  image?: ResolvedImage;
  error?: string;
}

export class ImageResolver {
  /** 同一张图在一篇笔记里可能被引用多次，缓存读取结果 */
  private readonly cache = new Map<string, Promise<ImageLookup>>();
  /** 全库文件名索引，首次需要兜底查找时建立（一次导出内复用） */
  private fileIndex: Map<string, TFile[]> | null = null;

  constructor(
    private readonly app: App,
    /** 当前笔记路径，用于解析相对链接 */
    private readonly sourcePath: string,
  ) {}

  resolve(rawLinkpath: string): Promise<ImageLookup> {
    const cached = this.cache.get(rawLinkpath);
    if (cached) return cached;

    const task = this.doResolve(rawLinkpath);
    this.cache.set(rawLinkpath, task);
    return task;
  }

  private async doResolve(rawLinkpath: string): Promise<ImageLookup> {
    const linkpath = sanitizeLinkpath(rawLinkpath);
    if (!linkpath) return { error: "图片路径为空" };
    if (/^(https?:|data:|file:)/i.test(linkpath)) {
      return { error: "不支持网络/本地外链图片，请先存入 Vault" };
    }

    const file = this.findFile(linkpath);
    if (!file) return { error: "Vault 中找不到该图片（已尝试文件名与相对路径匹配）" };

    try {
      // 【必须】走 Vault API，兼容 Obsidian 沙箱与移动端路径
      const buffer = await this.app.vault.readBinary(file);
      const bytes = new Uint8Array(buffer);
      // 只做格式识别，不在这里限制「哪些格式能用」——那是各渲染后端的能力，
      // 否则 PDF 里 Chromium 本来能渲染的 WebP/SVG 也会被误判为不可用。
      const meta = readImageMeta(bytes);
      if (!meta) {
        return { error: "无法识别图片格式或文件已损坏（支持 png/jpg/gif/bmp/webp/svg）" };
      }
      return { image: { file, bytes, meta } };
    } catch (error) {
      return { error: `读取图片失败：${errorMessage(error)}` };
    }
  }

  /**
   * 按文件名（小写）建立一次全库索引。
   * 一篇笔记里多张图片走「全库兜底」时，逐个 `getFiles().filter()` 是 O(文件数 × 图片数)；
   * 索引与 resolver 生命周期一致（每次导出新建），不会长期缓存导致新增文件不可见。
   */
  private getFileIndex(): Map<string, TFile[]> {
    if (this.fileIndex) return this.fileIndex;

    const index = new Map<string, TFile[]>();
    for (const file of this.app.vault.getFiles()) {
      const key = file.name.toLowerCase();
      const list = index.get(key);
      if (list) list.push(file);
      else index.set(key, [file]);
    }
    this.fileIndex = index;
    return index;
  }

  /** 在 Vault 中定位图片文件 */
  private findFile(linkpath: string): TFile | null {
    const dir = dirOf(this.sourcePath);
    const variants = unique([
      linkpath,
      safeDecodeUri(linkpath),
      linkpath.replace(/\\/g, "/"),
      safeDecodeUri(linkpath).replace(/\\/g, "/"),
    ]);

    for (const candidate of variants) {
      // ① Obsidian 官方解析（wikilink 短路径、同名文件、相对链接都覆盖）
      const fromCache = this.app.metadataCache.getFirstLinkpathDest(candidate, this.sourcePath);
      if (fromCache instanceof TFile) return fromCache;

      // ② 当作 Vault 绝对路径（去掉前导 / 与 ./）
      const rootPath = normalizePath(candidate.replace(/^\/+/, "").replace(/^\.\//, ""));
      if (rootPath) {
        const rootFile = this.app.vault.getAbstractFileByPath(rootPath);
        if (rootFile instanceof TFile) return rootFile;
      }

      // ③ 相对当前笔记所在目录
      if (dir) {
        const relativePath = normalizePath(`${dir}/${candidate.replace(/^\.\//, "")}`);
        const relativeFile = this.app.vault.getAbstractFileByPath(relativePath);
        if (relativeFile instanceof TFile) return relativeFile;
      }
    }

    // ④ 全库按文件名兜底（忽略扩展名大小写）
    const wantedName = baseName(linkpath).toLowerCase();
    if (!wantedName) return null;

    const candidates = [...(this.getFileIndex().get(wantedName) ?? [])];
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    candidates.sort((a, b) => {
      const aSameDir = dirOf(a.path) === dir ? 0 : 1;
      const bSameDir = dirOf(b.path) === dir ? 0 : 1;
      if (aSameDir !== bSameDir) return aSameDir - bSameDir;
      return a.path.split("/").length - b.path.split("/").length;
    });
    return candidates[0];
  }
}

/** 去掉 <> 包裹、锚点、查询串与多余空白 */
function sanitizeLinkpath(raw: string): string {
  let path = (raw ?? "").trim();
  if (path.startsWith("<") && path.endsWith(">")) path = path.slice(1, -1).trim();
  path = path.split("#")[0].split("?")[0].trim();
  return path;
}

function safeDecodeUri(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Vault 路径使用 / 分隔，取目录部分 */
function dirOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index >= 0 ? path.slice(0, index) : "";
}

function baseName(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}
