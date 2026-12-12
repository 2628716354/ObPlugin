/**
 * 【多笔记遍历层】
 * 从一篇笔记出发，沿 `[[笔记]]` / `![[笔记]]` / `[文字](笔记.md)` 递归收集子笔记，
 * 按链接出现顺序深度优先、以 Vault 路径去重（天然防环）。
 *
 * EPUB 与「合并导出 PDF」共用这一层，差异只在每篇笔记怎么渲染，所以这里只回答
 * 「按什么顺序、拿哪些笔记」，不碰渲染与打包。
 */
import type { App, TFile } from "obsidian";
import { extractLinkedNotes } from "./epub/links";

export interface LinkedNoteVisit {
  file: TFile;
  /** 已读出的原文（避免调用方重复读盘） */
  markdown: string;
}

/**
 * 深度优先遍历起始笔记与其链接到的笔记；回调可以是异步的，逐个串行执行。
 * 起始笔记自身也会回调一次，任何笔记只会被访问一次。
 */
export async function walkLinkedNotes(
  app: App,
  startFile: TFile,
  onNote: (visit: LinkedNoteVisit) => Promise<void> | void,
): Promise<void> {
  const visited = new Set<string>([startFile.path]);

  const visit = async (file: TFile): Promise<void> => {
    const markdown = await app.vault.cachedRead(file);
    await onNote({ file, markdown });

    for (const linked of extractLinkedNotes(app, markdown, file.path)) {
      if (visited.has(linked.file.path)) continue;
      visited.add(linked.file.path);
      await visit(linked.file);
    }
  };

  await visit(startFile);
}
