/**
 * 【笔记嵌入层】
 *
 * 两件事，分别对应「独占一行」和「行内」两种 `![[某笔记]]`：
 * 1. `expandNoteEmbeds`：独占一行的嵌入直接展开成被嵌入笔记的正文，和阅读视图一致；
 * 2. `degradeNoteEmbeds`：行内嵌入（或读取失败的整行嵌入）降级成笔记名，
 *    否则 markdown 层会把它当成图片去解析，最终在文中印出【图片缺失】。
 *
 * 展开带环检测（A 嵌 B、B 又嵌 A）、代码块保护与最大深度限制。
 */
import type { Root } from "mdast";
import { stripYamlFrontmatter } from "./parse";

/** 被嵌入笔记的内容；path 用于环检测（同一篇笔记在多处嵌入是允许的） */
export interface EmbedContent {
  path: string;
  markdown: string;
}

export type EmbedLookup = (target: string) => Promise<EmbedContent | null>;

/** 整行只有 ![[...]]（允许两侧空白） */
const WHOLE_LINE_EMBED = /^\s*!\[\[([^\]\n]+)\]\]\s*$/;
/** 最多展开几层，避免深层套娃把导出拖死 */
const MAX_DEPTH = 3;

/**
 * 把整行 `![[笔记]]` 展开成正文；带 `#小节` 的嵌入无法同步截取，保留原样交给降级逻辑。
 * 查找失败（目标不存在 / 不是笔记）时同样保留原样。
 */
export async function expandNoteEmbeds(
  markdown: string,
  lookup: EmbedLookup,
  options: { depth?: number; visiting?: Set<string> } = {},
): Promise<string> {
  const depth = options.depth ?? 0;
  const visiting = options.visiting ?? new Set<string>();
  if (depth >= MAX_DEPTH || !markdown.includes("![[")) return markdown;

  const out: string[] = [];
  let fence = "";

  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (marker === fence) fence = "";
      out.push(line);
      continue;
    }
    if (fence) {
      out.push(line);
      continue;
    }

    const match = WHOLE_LINE_EMBED.exec(line);
    if (!match) {
      out.push(line);
      continue;
    }

    const target = match[1].split("|")[0].trim();
    if (!target || target.includes("#")) {
      out.push(line);
      continue;
    }

    const content = await lookup(target);
    if (!content || visiting.has(content.path)) {
      out.push(line);
      continue;
    }

    visiting.add(content.path);
    const expanded = await expandNoteEmbeds(stripYamlFrontmatter(content.markdown), lookup, {
      depth: depth + 1,
      visiting,
    });
    visiting.delete(content.path);

    const body = expanded.trim();
    if (!body) continue;
    // 前后各留一个空行，避免嵌入正文与上下文粘成同一段
    if (out.length > 0 && out[out.length - 1].trim() !== "") out.push("");
    out.push(body, "");
  }

  return out.join("\n");
}

/**
 * 把「其实是笔记」的 wikiImage 节点换成笔记名文本。
 * isNote 由调用方用 Obsidian 的链接解析判断（能解析成 .md 才算笔记）。
 */
export function degradeNoteEmbeds(tree: Root, isNote: (linkpath: string) => boolean): void {
  const walk = (parent: { children?: unknown[] }): void => {
    if (!Array.isArray(parent.children)) return;
    const next: unknown[] = [];
    for (const child of parent.children as Array<{
      type?: string;
      linkpath?: string;
      alt?: string;
      children?: unknown[];
    }>) {
      if (child.type === "wikiImage" && isNote(String(child.linkpath ?? ""))) {
        const name = noteDisplayName(child);
        if (name) {
          next.push({ type: "text", value: name });
          continue;
        }
        continue;
      }
      walk(child);
      next.push(child);
    }
    parent.children = next;
  };
  walk(tree);
}

/** 嵌入的显示名：有别名用别名，否则用文件名（去掉 .md） */
function noteDisplayName(node: { linkpath?: string; alt?: string }): string {
  const linkpath = String(node.linkpath ?? "").trim();
  const alt = String(node.alt ?? "").trim();
  if (alt && alt !== linkpath) return alt;
  const base = linkpath.split(/[\\/]/).pop() ?? linkpath;
  return base.replace(/\.md$/i, "");
}
