/**
 * 给「实时预览」生成带序号的用例。
 *
 * 主题作者在 @settings 里写的 heading 标题本身就带层级序号（如 2.2.3.1 Header 1），
 * 左侧设置列表显示的就是它。这里用同一份标题生成预览用例，用户改完某项就能按
 * 序号在预览里找到对应效果。不复制主题算法、不派生颜色：样式仍由 Obsidian 的
 * MarkdownRenderer + 主题 CSS 变量决定。
 */
import { localizedTitle } from "./locale";
import { groupSettingsByScope, type ScopeGroup } from "./scope";
import type { StyleSection } from "./types";

/** 基础示例：无论主题提供哪些分组，都先给一段完整笔记看整体效果。 */
const BASE_SAMPLE = [
  "# 把重要的内容留下来",
  "",
  "这是**加粗文字**，这是*斜体文字*，还有值得记住的==高亮==。",
  "",
  "> [!note] 灵感",
  "> 每一种颜色，都让同一篇笔记有了不同的气质。",
  "",
  "- [x] 整理今天的笔记",
  "- [ ] 完成一个小目标",
  "",
  "```css",
  "--accent: var(--interactive-accent);",
  "```",
  "",
  "| 场景 | 建议 |",
  "| --- | --- |",
  "| 正文 | 保持足够对比度 |",
  "| 强调 | 只用一种主色 |",
  "",
].join("\n");

function groupText(group: ScopeGroup): string {
  const last = group.headings[group.headings.length - 1];
  const title = last ? localizedTitle(last) : group.sectionName;
  return `${title} ${group.settings.map((setting) => setting.id ?? "").join(" ")}`.toLowerCase();
}

const CN_LEVELS = ["一", "二", "三", "四", "五", "六"];
const HEADING_HINTS = CN_LEVELS.map((cn, index) => ({
  level: index + 1,
  pattern: new RegExp(`header\\s*${index + 1}\\b|\\bh${index + 1}\\b|${cn}级标题`),
}));

/** 按分组标题 / 变量 id 挑选一小段最能体现该组样式的 Markdown。 */
export function sampleForGroup(group: ScopeGroup): string {
  const text = groupText(group);
  if (/h1\s*[-~至]\s*h6|文内标题|所有标题|headings/.test(text)) {
    return ["# 一级标题示例", "## 二级标题示例", "### 三级标题示例", "#### 四级标题示例", "##### 五级标题示例", "###### 六级标题示例"].join("\n\n");
  }
  for (const { level, pattern } of HEADING_HINTS) {
    if (pattern.test(text)) {
      return `${"#".repeat(level)} 这是${CN_LEVELS[level - 1]}级标题示例`;
    }
  }
  if (/高亮|highlight|mark/.test(text)) return "这段文字里有 ==高亮内容==，可以直接对比高亮色。";
  if (/callout|提示框|标注框|admonition/.test(text)) {
    return ["> [!tip] 提示框示例", "> 修改提示框相关设置后，这一块的边框与底色会跟着变。"].join("\n");
  }
  if (/代码|codeblock|code block|syntax|pre\b/.test(text)) {
    return ["```ts", "const note = \"把重要的内容留下来\";", "console.log(note);", "```"].join("\n");
  }
  if (/表格|table/.test(text)) {
    return ["| 列一 | 列二 |", "| --- | --- |", "| 正文 | 强调 |"].join("\n");
  }
  if (/引用|blockquote|quote/.test(text)) return "> 这是一段引用文字，用来观察引用样式。";
  if (/任务|复选|checkbox|task|todo/.test(text)) {
    return ["- [x] 已完成的任务", "- [ ] 待完成的任务"].join("\n");
  }
  if (/列表|list|bullet|ordered/.test(text)) {
    return ["- 无序列表第一项", "- 无序列表第二项", "", "1. 有序列表第一项", "2. 有序列表第二项"].join("\n");
  }
  if (/链接|link|url|anchor/.test(text)) return "这是一个[链接示例](https://example.com)，用来观察链接颜色与下划线。";
  if (/标签|tag/.test(text)) return "行内标签示例：#样式设置 #Obsidian";
  if (/加粗|粗体|bold|strong/.test(text)) return "这是**加粗文字**示例。";
  if (/斜体|italic|emphasis/.test(text)) return "这是*斜体文字*示例。";
  if (/数学|公式|math|katex|latex/.test(text)) return "行内公式 $x^2 + y^2 = z^2$，独立公式：$$\\sum_{i=1}^{n} i$$";
  if (/脚注|footnote/.test(text)) return "带脚注的文字[^1]。\n\n[^1]: 这是脚注内容。";
  if (/图片|image|img/.test(text)) return "图片相关设置会影响笔记里嵌入的图像（此处不加载外部图片，避免污染预览）。";
  if (/字体|字号|font|lineheight|行高/.test(text)) {
    return "这是一段正文示例，观察字体、字号与行高调整后的效果。";
  }
  return "这是一段普通正文示例，修改对应设置后观察这一段的样式变化。";
}

/** 生成完整预览 Markdown：基础示例 + 每个内容分组一条带原标题（含序号）的用例。 */
export function buildPreviewMarkdown(sections: StyleSection[]): string {
  const groups = groupSettingsByScope(sections).content;
  const parts = [BASE_SAMPLE];
  for (const group of groups) {
    const last = group.headings[group.headings.length - 1];
    const title = last ? localizedTitle(last) : group.sectionName;
    if (!title) continue;
    parts.push(`---\n\n**${title}**\n\n${sampleForGroup(group)}`);
  }
  return `${parts.join("\n\n")}\n`;
}
