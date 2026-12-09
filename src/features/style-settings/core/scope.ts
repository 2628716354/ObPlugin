/**
 * 把 @settings 配置项按「作用范围」归成两大块，供左侧面板使用。
 *
 * 这是纯显示层分类：绝不改写任何值、不生成新变量。判断只依据主题作者写的
 * 变量 id / 标题 / 多语言标题，用保守词表 + 分词精确匹配，宁可归到「界面」也不乱猜。
 * 历史上按角色猜颜色并写回主题曾把整个界面配色改乱，这里只分组、不写值。
 */
import { SettingType } from "./types";
import type { Heading, SettingMeta, StyleSection, StyleSetting } from "./types";

export type SettingScope = "interface" | "content";

export interface ScopeGroup {
  /** 唯一键，用于折叠状态记忆 */
  key: string;
  sectionId: string;
  sectionName: string;
  /** 主题内部的 heading 链，用于显示小节标题 */
  headingPath: string[];
  /** heading 原始项，供 UI 取多语言标题 */
  headings: Heading[];
  /** 该组下的叶子设置项（不含 heading） */
  settings: StyleSetting[];
}

export interface ScopedSettings {
  interface: ScopeGroup[];
  content: ScopeGroup[];
}

/** 只在笔记内容里体现、右侧预览能看到效果。 */
const CONTENT_WORDS: readonly string[] = [
  "h1", "h2", "h3", "h4", "h5", "h6", "heading", "headings", "header", "headers",
  "highlight", "highlights", "mark", "marked",
  "callout", "callouts", "admonition", "admonitions",
  "code", "codeblock", "codeblocks", "pre", "syntax", "inline",
  "table", "tables",
  "blockquote", "blockquotes", "quote", "quotes",
  "list", "lists", "bullet", "bullets", "ordered",
  "link", "links", "url", "anchor",
  "tag", "tags",
  "checkbox", "checkboxes", "task", "tasks", "todo",
  "bold", "italic", "strong", "emphasis",
  "embed", "embeds", "canvas",
  "frontmatter", "metadata", "properties", "property",
  "footnote", "footnotes",
  "math", "katex", "latex", "formula",
  "mermaid", "diagram", "flowchart",
  "image", "images", "img",
  "editor", "paragraph", "content",
];

const CONTENT_PHRASES: readonly string[] = [
  "标题", "高亮", "提示框", "标注框", "代码", "表格", "引用", "列表", "链接",
  "标签", "任务", "复选", "加粗", "斜体", "画布", "嵌入", "属性", "脚注",
  "公式", "图表", "图片", "编辑器", "正文", "段落", "标记", "笔记内容",
];

/** 影响整个 Obsidian 界面（主题、背景、文字、侧栏、控件等）。 */
const INTERFACE_WORDS: readonly string[] = [
  "background", "backgrounds", "bg",
  "sidebar", "nav", "navigation", "ribbon", "titlebar", "statusbar", "status",
  "tab", "tabs", "workspace", "pane", "panel", "scrollbar", "scroll",
  "border", "borders", "outline", "divider", "separator",
  "accent", "interactive", "interactiveaccent",
  "button", "buttons", "input", "dropdown", "modal", "dialog", "tooltip",
  "menu", "menus", "icon", "icons",
  "font", "fontfamily", "fontsize", "fontweight", "lineheight",
  "theme", "themes", "shadow", "radius", "opacity",
  "hover", "focus", "disabled", "selected",
];

const INTERFACE_PHRASES: readonly string[] = [
  "背景", "界面", "全局", "侧栏", "侧边栏", "导航", "标题栏", "状态栏",
  "标签页", "工作区", "边框", "滚动条", "按钮", "输入框", "弹窗", "菜单",
  "字体", "字号", "行高", "主题", "文字", "文本", "强调色", "主色", "图标",
  "分隔线", "阴影", "圆角", "透明", "外观",
];

/** 汇总一个设置项所有可用于分类的文本（含多语言标题）。 */
function settingText(setting: SettingMeta): string {
  const parts: string[] = [setting.id ?? "", setting.title ?? ""];
  for (const [key, value] of Object.entries(setting)) {
    if (key.startsWith("title.") && typeof value === "string") parts.push(value);
  }
  return parts.join(" ").toLowerCase();
}

function paddedTokens(text: string): string {
  return ` ${text.replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ").trim()} `;
}

function matches(text: string, words: readonly string[], phrases: readonly string[]): boolean {
  for (const phrase of phrases) {
    if (text.includes(phrase)) return true;
  }
  const padded = paddedTokens(text);
  return words.some((word) => padded.includes(` ${word} `));
}

/** 单个设置项的作用范围；无法判断时保守归入「界面」。 */
export function classifySettingScope(setting: StyleSetting): SettingScope {
  const text = settingText(setting);
  // content 优先：一个变量同时命中两类词时，按「预览里能看到」处理更直观。
  if (matches(text, CONTENT_WORDS, CONTENT_PHRASES)) return "content";
  if (matches(text, INTERFACE_WORDS, INTERFACE_PHRASES)) return "interface";
  return "interface";
}

/** 一组设置的归属：按叶子项投票，平票或只有说明文字时用 heading 链判断。 */
export function classifyGroupScope(settings: StyleSetting[], headingPath: string[]): SettingScope {
  let content = 0;
  let ui = 0;
  for (const setting of settings) {
    if (setting.type === SettingType.INFO_TEXT) continue;
    if (classifySettingScope(setting) === "content") content += 1;
    else ui += 1;
  }
  if (content > ui) return "content";
  if (ui > content) return "interface";
  const pathText = headingPath.join(" ").toLowerCase();
  if (matches(pathText, CONTENT_WORDS, CONTENT_PHRASES)) return "content";
  return "interface";
}

/** 把各主题 / 片段的 @settings 拆成「主题 + heading 链」的小组，再按作用范围分成两大块。 */
export function groupSettingsByScope(sections: StyleSection[]): ScopedSettings {
  const result: ScopedSettings = { interface: [], content: [] };
  for (const section of sections) {
    let path: string[] = [];
    let pathHeadings: Heading[] = [];
    let bucket: StyleSetting[] = [];
    let bucketPath: string[] = [];
    let bucketHeadings: Heading[] = [];
    let groupIndex = 0;

    const flush = (): void => {
      if (!bucket.length) return;
      const scope = classifyGroupScope(bucket, bucketPath);
      result[scope].push({
        key: `${section.id}::${bucketPath.join("/") || "root"}::${groupIndex++}`,
        sectionId: section.id,
        sectionName: section.name,
        headingPath: [...bucketPath],
        headings: [...bucketHeadings],
        settings: [...bucket],
      });
      bucket = [];
    };

    for (const setting of section.settings) {
      if (setting.type !== SettingType.HEADING) {
        bucket.push(setting);
        continue;
      }
      flush();
      const h = setting as Heading;
      const level = h.level ?? 1;
      if (level <= 0) {
        path = [];
        pathHeadings = [];
      } else {
        path = path.slice(0, level - 1);
        pathHeadings = pathHeadings.slice(0, level - 1);
        path[level - 1] = h.title ?? "";
        pathHeadings[level - 1] = h;
        path = path.slice(0, level);
        pathHeadings = pathHeadings.slice(0, level);
      }
      bucketPath = path.filter(Boolean);
      bucketHeadings = pathHeadings.filter(Boolean);
    }
    flush();
  }
  return result;
}

/** 小节显示标题：最内层 heading，没有 heading 时用主题名。 */
export function groupTitle(group: ScopeGroup): string {
  return group.headingPath.length
    ? group.headingPath[group.headingPath.length - 1]
    : group.sectionName;
}
