/**
 * 【markdown 解析层】
 * 用 remark + remark-gfm 把笔记文本解析成 mdast 语法树（支持表格、删除线等 GFM 语法），
 * 再挂上自定义 wiki 插件：图片 / 嵌入转成 wikiImage 节点，普通双链换成显示文字。
 */
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import type { Root } from "mdast";
import { splitFrontmatter } from "../../../core/frontmatter";
import { stripObsidianComments } from "../../../core/markdown";
import { remarkWikiImages } from "./wiki-image";
import { remarkWikiLinks } from "./wiki-link";

export { stripObsidianComments } from "../../../core/markdown";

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
  return splitFrontmatter(String(markdown ?? "")).body;
}

/** 解析 markdown 文本，返回已替换好 wiki 图片 / 链接节点的 mdast Root */
export function parseMarkdown(markdown: string): Root {
  const tree = processor.parse(stripObsidianComments(stripYamlFrontmatter(markdown)));
  return processor.runSync(tree) as Root;
}
