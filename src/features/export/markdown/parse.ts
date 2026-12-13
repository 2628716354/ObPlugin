/**
 * 【markdown 解析层】
 * 用 remark + remark-gfm 把笔记文本解析成 mdast 语法树（支持表格、删除线等 GFM 语法），
 * 再挂上自定义 wiki 插件：图片 / 嵌入转成 wikiImage 节点，普通双链换成显示文字。
 */
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import type { Root } from "mdast";
import { remarkWikiImages } from "./wiki-image";
import { remarkWikiLinks } from "./wiki-link";

/**
 * 复用同一个 Processor，避免每次导出都重建解析器。
 * remark() 已内置 remark-parse；wiki 插件是 transformer，必须 runSync 才会执行。
 */
const processor = remark().use(remarkGfm).use(remarkWikiImages).use(remarkWikiLinks);

/**
 * 去掉开头的 YAML front matter（Obsidian 属性区块）。
 * remark 不认识它：`---` 会变成分隔线、`title: xxx` 会变成一级标题，直接印进导出文件。
 */
export function stripYamlFrontmatter(markdown: string): string {
  const source = String(markdown ?? "").replace(/^\uFEFF/, "");
  if (!/^---[ \t]*\r?\n/.test(source)) return markdown;
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  return match ? source.slice(match[0].length) : markdown;
}

/**
 * 去掉 Obsidian 的 `%% 注释 %%`。
 *
 * 阅读视图不渲染这类注释，但 remark 不认识它，不剥掉就会把注释原文印进 PDF / DOCX / EPUB
 * （表格增强的配置注释也在其中）。代码围栏与行内代码里的 `%%` 保持原样。
 */
export function stripObsidianComments(markdown: string): string {
  if (!markdown.includes("%%")) return markdown;

  const out: string[] = [];
  let fence = "";
  let inComment = false;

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

    const startedInComment = inComment;
    let kept = "";
    let index = 0;
    while (index < line.length) {
      if (inComment) {
        const end = line.indexOf("%%", index);
        if (end < 0) break;
        inComment = false;
        index = end + 2;
      } else {
        const start = line.indexOf("%%", index);
        if (start < 0) {
          kept += line.slice(index);
          break;
        }
        kept += line.slice(index, start);
        inComment = true;
        index = start + 2;
      }
    }

    // 整行都落在注释里就删掉这行，避免留下一堆空行改变段落结构
    if (kept.length === 0 && (startedInComment || line.includes("%%"))) continue;
    out.push(kept);
  }

  return out.join("\n");
}

/** 解析 markdown 文本，返回已替换好 wiki 图片 / 链接节点的 mdast Root */
export function parseMarkdown(markdown: string): Root {
  const tree = processor.parse(stripObsidianComments(stripYamlFrontmatter(markdown)));
  return processor.runSync(tree) as Root;
}
