/**
 * 【EPUB 子笔记收集层】
 * 从 markdown 原文提取指向其他笔记的链接（[[笔记]]、![[笔记]]、[文字](笔记.md)），
 * 并用 Obsidian 的链接解析拿到 TFile，供 build.ts 递归成书。
 *
 * 注意：wiki 笔记嵌入会被 markdown 解析层转成 wikiImage 节点，EPUB 里应作为独立章节，
 * 因此渲染前要用 removeNoteEmbeds() 把这些「其实是笔记」的图片节点剔除，避免误报图片缺失。
 */
import { App, TFile } from "obsidian";

/** ![[...]] 或 [[...]]，第二组为内部内容 */
const WIKI_LINK_RE = /(!?)\[\[([^\]\n]+?)\]\]/g;
/** 标准 markdown 链接 / 图片：[文字](目标 "标题") */
const MD_LINK_RE = /\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;

export interface LinkedNote {
  file: TFile;
  /** 是否为 ![[笔记]] 嵌入 */
  viaEmbed: boolean;
}

/** 把一个链接路径解析成 Vault 内的 markdown 文件；不是笔记时返回 null */
export function resolveNoteFile(app: App, linkpath: string, sourcePath: string): TFile | null {
  const raw = (linkpath ?? "").trim();
  if (!raw) return null;
  if (/^(https?:|mailto:|data:|tel:)/i.test(raw)) return null;

  for (const variant of unique([raw, safeDecodeUri(raw)])) {
    const cleaned = variant
      .replace(/^<|>$/g, "")
      .split("#")[0]
      .split("?")[0]
      .trim();
    if (!cleaned) continue;

    // ① Obsidian 官方解析（wiki 短路径 / 相对路径）
    const fromCache = app.metadataCache.getFirstLinkpathDest(cleaned, sourcePath);
    if (fromCache instanceof TFile && fromCache.extension === "md") return fromCache;

    // ② Vault 绝对路径兜底
    const direct = app.vault.getAbstractFileByPath(cleaned.replace(/^\.?\//, ""));
    if (direct instanceof TFile && direct.extension === "md") return direct;
  }
  return null;
}

/**
 * 按出现顺序提取笔记链接（同目标去重、跳过自身与非笔记链接）。
 * 递归与章节顺序由 build.ts 控制，这里只回答「本篇指向了谁」。
 */
export function extractLinkedNotes(app: App, markdown: string, sourcePath: string): LinkedNote[] {
  const out: LinkedNote[] = [];
  const seen = new Set<string>();

  const push = (linkpath: string, viaEmbed: boolean): void => {
    const file = resolveNoteFile(app, linkpath, sourcePath);
    if (!file || file.path === sourcePath || seen.has(file.path)) return;
    seen.add(file.path);
    out.push({ file, viaEmbed });
  };

  for (const match of markdown.matchAll(WIKI_LINK_RE)) {
    const inner = match[2];
    const target = inner.split("|")[0].split("#")[0].trim();
    if (target) push(target, match[1] === "!");
  }

  for (const match of markdown.matchAll(MD_LINK_RE)) {
    // 图片链接（![](...)）也会命中，交给 resolveNoteFile 过滤成 null
    push(match[1], false);
  }

  return out;
}

/**
 * 剔除「指向笔记的 wiki 嵌入」节点。
 * ![[某笔记]] 会被 markdown 层转成 wikiImage，如果不剔除，EPUB 章节里会显示【图片缺失】。
 */
export function removeNoteEmbeds(tree: { children?: unknown[] }, app: App, sourcePath: string): void {
  const walk = (parent: { children?: unknown[] }): void => {
    if (!Array.isArray(parent.children)) return;

    const next: unknown[] = [];
    for (const child of parent.children as Array<{ type?: string; linkpath?: string; children?: unknown[] }>) {
      if (
        child.type === "wikiImage" &&
        resolveNoteFile(app, String(child.linkpath ?? ""), sourcePath)
      ) {
        continue;
      }
      walk(child);
      next.push(child);
    }
    parent.children = next;
  };

  walk(tree);
}

function safeDecodeUri(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}
