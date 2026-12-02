/**
 * 【markdown 解析层】
 * 用 remark + remark-gfm 把笔记文本解析成 mdast 语法树（支持表格、删除线等 GFM 语法），
 * 再挂上自定义 wiki 图片插件，把 ![[...]] 转成 wikiImage 节点。
 */
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import type { Root } from "mdast";
import { remarkWikiImages } from "./wiki-image";

/**
 * 复用同一个 Processor，避免每次导出都重建解析器。
 * remark() 已内置 remark-parse；wiki 图片插件是 transformer，必须 runSync 才会执行。
 */
const processor = remark().use(remarkGfm).use(remarkWikiImages);

/** 解析 markdown 文本，返回已替换好 wiki 图片节点的 mdast Root */
export function parseMarkdown(markdown: string): Root {
  const tree = processor.parse(markdown);
  return processor.runSync(tree) as Root;
}
