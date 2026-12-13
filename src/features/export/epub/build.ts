/**
 * 【EPUB 导出流水线】
 * 从当前笔记出发，沿 [[笔记]] / ![[笔记]] / [文字](笔记.md) 递归收集子笔记（去重防环），
 * 每篇笔记渲染成一个章节，最后交给 package.ts 打成单个 .epub。
 * 图片全部内嵌进包内 OEBPS/images，不产生外部引用。
 *
 * 章节分两遍处理：先收集并生成各章标题锚点，再渲染正文，
 * 这样 `[[其他笔记#小节]]` 才能解析成 `chapter-N.xhtml#锚点`（跨章跳转）。
 */
import { App, TFile } from "obsidian";
import type { Root } from "mdast";
import { parseMarkdown } from "../markdown/parse";
import { parseWikiUrl } from "../markdown/wiki-link";
import { ImageResolver } from "../images/resolve";
import { walkLinkedNotes, type LinkedNoteVisit } from "../notes";
import { buildHeadingAnchors, headingAnchorKey, type HeadingAnchorPlan } from "../render/anchors";
import { removeNoteEmbeds, resolveNoteFile } from "./links";
import { buildEpubPackage, type EpubChapter, type EpubImage } from "./package";
import { renderEpubChapter } from "./render";

export interface EpubBuildOptions {
  /** 书内语言，默认 zh-CN */
  language?: string;
  author?: string;
  /** 表格增强全局默认；不传则不套用单表注释 */
  tableDefaults?: import("../../table-plus/export-meta").TablePlusDefaults;
}

export interface EpubBuildResult {
  bytes: Uint8Array;
  missing: { linkpath: string; reason: string }[];
  /** 实际收录的章节数（含当前笔记） */
  chapterCount: number;
}

interface PreparedChapter extends LinkedNoteVisit {
  tree: Root;
  anchors: HeadingAnchorPlan;
  fileName: string;
}

/** 递归收集并打包；遍历顺序与去重由共享的 notes.ts 决定 */
export async function buildEpub(
  app: App,
  startFile: TFile,
  options: EpubBuildOptions = {},
): Promise<EpubBuildResult> {
  const visits: LinkedNoteVisit[] = [];
  await walkLinkedNotes(app, startFile, (visit) => {
    visits.push(visit);
  });

  // 第一遍：解析并登记每章的标题锚点，供其他章节生成跨章链接
  const prepared: PreparedChapter[] = visits.map((visit, index) => {
    const tree = parseMarkdown(visit.markdown);
    // ![[某笔记]] 会作为独立章节收录，这里剔除误判成图片的节点
    removeNoteEmbeds(tree, app, visit.file.path);
    return {
      ...visit,
      tree,
      anchors: buildHeadingAnchors(tree, { prefix: `ch${index + 1}` }),
      fileName: `text/chapter-${index + 1}.xhtml`,
    };
  });
  const chapterByPath = new Map(prepared.map((chapter) => [chapter.file.path, chapter]));

  const chapters: EpubChapter[] = [];
  const images: EpubImage[] = [];
  const missing: { linkpath: string; reason: string }[] = [];

  // 第二遍：渲染正文，内部链接此时已能落到具体章节与锚点
  for (const [index, chapter] of prepared.entries()) {
    const chapterIndex = index + 1;
    const rendered = await renderEpubChapter(chapter.tree, new ImageResolver(app, chapter.file.path), {
      chapterIndex,
      idPrefix: `ch${chapterIndex}`,
      anchors: chapter.anchors,
      resolveLink: createEpubLinkResolver(app, chapter, chapterByPath),
      table: {
        markdown: chapter.markdown,
        defaults: options.tableDefaults ?? {
          enabled: false,
          zebra: false,
          compact: false,
          threeLine: false,
          stickyHeader: false,
          freezeFirstColumn: false,
        },
      },
    });

    chapters.push({
      fileName: chapter.fileName,
      title: chapter.file.basename,
      body: rendered.body,
      headings: rendered.headings,
    });
    images.push(...rendered.images);
    missing.push(...rendered.missing);
  }

  const bytes = buildEpubPackage({
    title: startFile.basename,
    language: options.language ?? "zh-CN",
    author: options.author,
    chapters,
    images,
  });

  return { bytes, missing, chapterCount: chapters.length };
}

/**
 * 内部链接解析：
 * - `[[其他笔记#小节]]` → `chapter-N.xhtml#锚点`；
 * - `[[#小节]]` → 当前章的 `#锚点`；
 * - `[文字](笔记.md#小节)` 同样支持；
 * - 指向未收录的笔记 / 找不到的标题时返回 null，退化成纯文字。
 */
function createEpubLinkResolver(
  app: App,
  source: PreparedChapter,
  chapters: Map<string, PreparedChapter>,
): (url: string) => string | null {
  const anchorOf = (target: PreparedChapter, heading: string): string | null => {
    // 章节文件都在 OEBPS/text/ 下：指向其他章用同目录相对文件名，指自己用纯 #锚点
    const filePart = target.file.path === source.file.path ? "" : target.fileName.replace(/^text\//, "");
    if (!heading) return filePart || "#";
    const id = target.anchors.byText.get(headingAnchorKey(heading));
    if (!id) return null;
    return filePart ? `${filePart}#${id}` : `#${id}`;
  };

  return (url: string): string | null => {
    if (/^(https?:|mailto:|tel:|data:)/i.test(url)) return url;

    const wiki = parseWikiUrl(url);
    if (wiki) {
      const targetFile = wiki.note ? resolveNoteFile(app, wiki.note, source.file.path) : source.file;
      const target = targetFile ? chapters.get(targetFile.path) : undefined;
      return target ? anchorOf(target, wiki.heading) : null;
    }

    const hashIndex = url.indexOf("#");
    const rawPath = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
    const rawHash = hashIndex >= 0 ? url.slice(hashIndex + 1) : "";
    // Markdown 页内链接 [文字](#标题)：直接落到当前章锚点
    if (!rawPath) return rawHash ? anchorOf(source, safeDecode(rawHash)) : null;

    const targetFile = resolveNoteFile(app, rawPath, source.file.path);
    const target = targetFile ? chapters.get(targetFile.path) : undefined;
    if (!target) return null;
    return anchorOf(target, safeDecode(rawHash));
  };
}

function safeDecode(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
