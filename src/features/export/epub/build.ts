/**
 * 【EPUB 导出流水线】
 * 从当前笔记出发，沿 [[笔记]] / ![[笔记]] / [文字](笔记.md) 递归收集子笔记（去重防环），
 * 每篇笔记渲染成一个章节，最后交给 package.ts 打成单个 .epub。
 * 图片全部内嵌进包内 OEBPS/images，不产生外部引用。
 */
import { App, TFile } from "obsidian";
import { parseMarkdown } from "../markdown/parse";
import { ImageResolver } from "../images/resolve";
import { extractLinkedNotes, removeNoteEmbeds } from "./links";
import { buildEpubPackage, type EpubChapter, type EpubImage } from "./package";
import { renderEpubChapter } from "./render";

export interface EpubBuildOptions {
  /** 书内语言，默认 zh-CN */
  language?: string;
  author?: string;
}

export interface EpubBuildResult {
  bytes: Uint8Array;
  missing: { linkpath: string; reason: string }[];
  /** 实际收录的章节数（含当前笔记） */
  chapterCount: number;
}

/** 递归收集并打包；visited 以 Vault 路径去重，天然防止链接环 */
export async function buildEpub(
  app: App,
  startFile: TFile,
  options: EpubBuildOptions = {},
): Promise<EpubBuildResult> {
  const chapters: EpubChapter[] = [];
  const images: EpubImage[] = [];
  const missing: { linkpath: string; reason: string }[] = [];
  const visited = new Set<string>([startFile.path]);

  const visit = async (file: TFile): Promise<void> => {
    const markdown = await app.vault.cachedRead(file);
    const tree = parseMarkdown(markdown);
    // ![[某笔记]] 会作为独立章节收录，这里剔除误判成图片的节点
    removeNoteEmbeds(tree, app, file.path);

    const chapterIndex = chapters.length + 1;
    const rendered = await renderEpubChapter(tree, new ImageResolver(app, file.path), {
      chapterIndex,
      idPrefix: `ch${chapterIndex}`,
    });

    chapters.push({
      fileName: `text/chapter-${chapterIndex}.xhtml`,
      title: file.basename,
      body: rendered.body,
      headings: rendered.headings,
    });
    images.push(...rendered.images);
    missing.push(...rendered.missing);

    // 按文档中链接出现顺序递归，先当前笔记的直接子笔记，再深入
    for (const linked of extractLinkedNotes(app, markdown, file.path)) {
      if (visited.has(linked.file.path)) continue;
      visited.add(linked.file.path);
      await visit(linked.file);
    }
  };

  await visit(startFile);

  const bytes = buildEpubPackage({
    title: startFile.basename,
    language: options.language ?? "zh-CN",
    author: options.author,
    chapters,
    images,
  });

  return { bytes, missing, chapterCount: chapters.length };
}
