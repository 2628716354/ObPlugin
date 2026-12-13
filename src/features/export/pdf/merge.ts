/**
 * 【合并导出 PDF】
 * 从当前笔记出发，把沿 `[[笔记]]` / `![[笔记]]` / `[文字](笔记.md)` 找到的子笔记
 * 合并成一本 PDF：每篇一章、从新页开始，书签仍由各自的标题生成。
 *
 * 遍历用共享的 notes.ts（与 EPUB 同一层），渲染用 pdf/render.ts 的同一份 HTML/CSS，
 * 所以合并件的排版参数、页眉页脚、图片内嵌规则与单篇导出完全一致。
 */
import type { App, TFile } from "obsidian";
import { walkLinkedNotes } from "../notes";
import { parseMarkdown } from "../markdown/parse";
import { ImageResolver } from "../images/resolve";
import { removeNoteEmbeds } from "../epub/links";
import { escapeHtml } from "../../../core/escape";
import type { MissingImageReport } from "../render/walk";
import { buildHtmlDocument, renderBlocks } from "./render";
import { printHtmlDocument } from "./export";
import { DEFAULT_PDF_SETTINGS, type PdfSettings } from "./options";
import type { PdfMetadata } from "./metadata";

export interface PdfChapter {
  title: string;
  /** 该章渲染后的正文块（与单篇导出同一套） */
  blocks: string[];
}

export interface MergedPdfResult {
  bytes: Uint8Array;
  missing: MissingImageReport[];
  /** 实际收录的章数（含当前笔记） */
  chapterCount: number;
}

/** 各章拼成 section 列表；预览弹窗直接复用这段 HTML，不必再打一次 PDF */
export function mergedSections(chapters: PdfChapter[]): string[] {
  return chapters.map((chapter) => {
    const startsWithHeading = /^\s*<h1\b/i.test(chapter.blocks[0] ?? "");
    const heading = startsWithHeading
      ? ""
      : `<h1 class="pdf-chapter-title">${escapeHtml(chapter.title)}</h1>`;
    const body = chapter.blocks.join("\n") || "<p>（空笔记）</p>";
    return `<section class="pdf-chapter">${heading}\n${body}</section>`;
  });
}

/**
 * 把各章拼成一份打印文档。
 * 章标题只在笔记自身没有以 h1 开头时补一个 —— 避免和作者写的标题重复两遍，同时保证
 * PDF 书签里有这一章。
 */
export function buildMergedHtml(
  chapters: PdfChapter[],
  title: string,
  settings: PdfSettings = DEFAULT_PDF_SETTINGS,
): string {
  return buildHtmlDocument(mergedSections(chapters), title, settings);
}

/** 递归收集起始笔记与链接到的子笔记，逐章渲染（预览与导出共用，避免收集两遍逻辑） */
export async function collectMergedChapters(
  app: App,
  startFile: TFile,
  tableDefaults?: import("../../table-plus/export-meta").TablePlusDefaults,
): Promise<{ chapters: PdfChapter[]; missing: MissingImageReport[] }> {
  const chapters: PdfChapter[] = [];
  const missing: MissingImageReport[] = [];

  await walkLinkedNotes(app, startFile, async ({ file, markdown }) => {
    const tree = parseMarkdown(markdown);
    // 子笔记已作为独立章节收录，剔除被误判成图片的 ![[笔记]] 节点
    removeNoteEmbeds(tree, app, file.path);
    const rendered = await renderBlocks(
      tree,
      new ImageResolver(app, file.path),
      tableDefaults ? { markdown, defaults: tableDefaults } : undefined,
    );

    chapters.push({ title: file.basename, blocks: rendered.blocks });
    missing.push(...rendered.missing);
  });

  return { chapters, missing };
}

/** 收集链接到的一整串笔记并打成一本 PDF */
export async function buildMergedPdf(
  app: App,
  startFile: TFile,
  settings: PdfSettings,
  metadata: PdfMetadata,
  tableDefaults?: import("../../table-plus/export-meta").TablePlusDefaults,
): Promise<MergedPdfResult> {
  const { chapters, missing } = await collectMergedChapters(app, startFile, tableDefaults);
  const html = buildMergedHtml(chapters, startFile.basename, settings);
  const bytes = await printHtmlDocument(html, startFile.basename, settings, metadata);
  return { bytes, missing, chapterCount: chapters.length };
}
