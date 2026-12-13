/**
 * YAML front matter 拆分：全项目唯一实现。
 *
 * wiki 的标签 / 属性处理与导出链路的「去掉 front matter」原先是两份实现，
 * 正则只在 BOM 与行尾空白处理上有细微差异。统一到这里：
 * - 支持开头 BOM（Obsidian 读到的文件可能带）
 * - 起始与结束的 `---` 允许行尾空白
 * - 没有 front matter 时 `frontmatter` 为 null、`body` 原样返回
 */
export interface FrontmatterSplit {
  /** frontmatter 内部文本；没有 frontmatter 时为 null */
  frontmatter: string | null;
  /** 去掉 frontmatter 后的正文 */
  body: string;
}

const FRONTMATTER_PATTERN = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(content: string): FrontmatterSplit {
  const match = content.match(FRONTMATTER_PATTERN);
  if (!match) return { frontmatter: null, body: content };
  return { frontmatter: match[1], body: content.slice(match[0].length) };
}
