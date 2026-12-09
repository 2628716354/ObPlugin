/**
 * 样式设置右侧的仿真预览。
 *
 * 只读 store 的值：从当前主题声明的 @settings 颜色项里按角色挑出主色 / 辅助色 /
 * 背景 / 文字，用 chroma 派生整套语义色写到预览根元素。它不生成、不写回任何设置，
 * 也不是真实 Obsidian 界面——只是让用户直观看到配色调整后的层次关系。
 */
import chroma from "chroma-js";
import { isValidSavedColor } from "../core/colors";
import { SettingType } from "../core/types";
import type { SettingValues, StyleSection } from "../core/types";

const FILE_TREE: Array<[string, string[]]> = [
  ["灵感收集", ["配色笔记", "学习笔记", "项目计划"]],
  ["学习日记", ["配色笔记"]],
  ["项目计划", ["配色笔记"]],
  ["生活记录", []],
  ["阅读摘录", ["配色笔记"]],
  ["随手记", ["配色笔记"]],
  ["抽屉", ["配色笔记"]],
];

export interface PreviewColors {
  primary: string;
  accent: string;
  background: string;
  text: string;
}

/** 从已保存值里挑一个匹配角色的颜色；找不到时用主题当前 CSS 变量值兜底。 */
function pickColor(
  sections: StyleSection[],
  values: SettingValues,
  readVar: (id: string) => string,
  roles: string[],
  fallbackVar: string,
  fallback: string,
): string {
  for (const section of sections) {
    for (const setting of section.settings) {
      if (
        setting.type !== SettingType.VARIABLE_COLOR &&
        setting.type !== SettingType.VARIABLE_THEMED_COLOR
      ) {
        continue;
      }
      const haystack = `${setting.id} ${setting.title}`.toLowerCase();
      if (!roles.some((role) => haystack.includes(role))) continue;
      const key = `${section.id}@@${setting.id}`;
      const saved = values[key];
      if (typeof saved === "string" && isValidSavedColor(saved)) return saved;
    }
  }
  const fromTheme = readVar(fallbackVar).trim();
  return isValidSavedColor(fromTheme) ? fromTheme : fallback;
}

export function resolvePreviewColors(
  sections: StyleSection[],
  values: SettingValues,
  readVar: (id: string) => string,
): PreviewColors {
  return {
    primary: pickColor(sections, values, readVar, ["accent", "primary"], "interactive-accent", "#7c4d5a"),
    accent: pickColor(sections, values, readVar, ["text-accent", "secondary"], "text-accent", "#b45b6d"),
    background: pickColor(sections, values, readVar, ["background-primary", "background"], "background-primary", "#1e1e1e"),
    text: pickColor(sections, values, readVar, ["text-normal", "text"], "text-normal", "#f2f2f2"),
  };
}

function readableOn(color: string): string {
  return chroma.contrast(color, "#ffffff") >= chroma.contrast(color, "#000000")
    ? "#ffffff"
    : "#000000";
}

export class StyleSettingsPreview {
  readonly el: HTMLElement;

  constructor(parent: HTMLElement) {
    this.el = parent.createDiv({ cls: "obplugin-style-preview" });
    const shell = this.el.createDiv({ cls: "obplugin-style-preview-shell" });

    const files = shell.createDiv({ cls: "obplugin-style-preview-files" });
    files.createDiv({ cls: "obplugin-style-preview-files-title", text: "文件" });
    let activeUsed = false;
    for (const [folder, children] of FILE_TREE) {
      const group = files.createDiv({ cls: "obplugin-style-preview-file-group" });
      group.createSpan({ cls: "obplugin-style-preview-file-arrow", text: "⌄" });
      group.createSpan({ cls: "obplugin-style-preview-file-icon", text: "▦" });
      group.createSpan({ text: folder });
      for (const child of children) {
        const active = child === "配色笔记" && !activeUsed;
        if (active) activeUsed = true;
        const item = files.createDiv({
          cls: `obplugin-style-preview-file-item${active ? " is-active" : ""}`,
        });
        item.createSpan({ cls: "obplugin-style-preview-file-icon", text: "◈" });
        item.createSpan({ text: child });
      }
    }

    const editor = shell.createDiv({ cls: "obplugin-style-preview-editor" });
    const tabs = editor.createDiv({ cls: "obplugin-style-preview-tabs" });
    for (const text of ["灵感", "配色笔记", "工作计划"]) {
      tabs.createSpan({
        cls: `obplugin-style-preview-tab${text === "配色笔记" ? " is-active" : ""}`,
        text,
      });
    }

    const doc = editor.createDiv({ cls: "obplugin-style-preview-doc" });
    doc.createDiv({ cls: "obplugin-style-preview-doc-crumb", text: "文件  /  灵感收集  /  配色笔记" });
    doc.createEl("h1", { text: "把重要的内容留下来" });
    const lead = doc.createEl("p");
    lead.createSpan({ text: "这是" });
    lead.createEl("strong", { text: "加粗文字" });
    lead.createSpan({ text: "，这是" });
    lead.createEl("em", { text: "斜体文字" });
    lead.createSpan({ text: "，还有值得记住的" });
    lead.createEl("mark", { text: "高亮" });
    lead.createSpan({ text: "。" });

    const callout = doc.createDiv({ cls: "obplugin-style-preview-callout" });
    callout.createSpan({ cls: "obplugin-style-preview-callout-icon", text: "✦" });
    callout.createSpan({ text: "每一种颜色，都让同一篇笔记有了不同的气质。" });

    doc.createEl("h2", { text: "三级标题 · 今日灵感" });
    doc.createEl("p", {
      text: "尝试将主色用于强调，辅助色用于装饰，让文字和背景保持清楚的层次。",
    });

    const outline = doc.createEl("ul", { cls: "obplugin-style-preview-outline" });
    outline.createEl("li", { text: "四级标题 · 小小的计划" });
    outline.createEl("li", { text: "五级标题 · 一个细节" });
    outline.createEl("li", { text: "六级标题 · 补充说明" });

    doc.createEl("h3", { text: "任务与清单" });
    const tasks = doc.createEl("ul", { cls: "obplugin-style-preview-tasks" });
    for (const text of ["整理今天的笔记", "完成一个小目标", "给新的想法留一点空间"]) {
      const task = tasks.createEl("li");
      task.createSpan({ cls: "obplugin-style-preview-task-check", text: "○" });
      task.createSpan({ text });
    }

    const numbered = doc.createEl("ol", { cls: "obplugin-style-preview-numbered" });
    numbered.createEl("li", { text: "记录一个想法" });
    numbered.createEl("li", { text: "连接已有的知识" });

    const code = doc.createDiv({ cls: "obplugin-style-preview-code" });
    code.createDiv({ cls: "obplugin-style-preview-code-lang", text: "css" });
    code.createDiv({
      text: "--accent: var(--interactive-accent);\n--background: var(--background-primary);",
    });
  }

  update(sections: StyleSection[], values: SettingValues, readVar: (id: string) => string): void {
    const colors = resolvePreviewColors(sections, values, readVar);
    const primary = chroma(colors.primary);
    const accent = chroma(colors.accent);
    const background = chroma(colors.background);
    const text = chroma(colors.text);
    const mix = (from: chroma.Color, to: chroma.Color, amount: number): string =>
      chroma.mix(from, to, amount, "rgb").css();

    const vars: Record<string, string> = {
      "--obplugin-preview-primary": colors.primary,
      "--obplugin-preview-accent": colors.accent,
      "--obplugin-preview-background": colors.background,
      "--obplugin-preview-text": colors.text,
      "--obplugin-preview-on-primary": readableOn(colors.primary),
      "--obplugin-preview-muted": mix(text, background, 0.32),
      "--obplugin-preview-faint": mix(text, background, 0.55),
      "--obplugin-preview-border": mix(text, background, 0.86),
      "--obplugin-preview-surface": mix(background, text, 0.04),
      "--obplugin-preview-surface-alt": mix(background, text, 0.08),
      "--obplugin-preview-sidebar": mix(background, primary, 0.1),
      "--obplugin-preview-callout": mix(accent, background, 0.12),
      "--obplugin-preview-highlight": mix(accent, background, 0.45),
    };
    for (const [name, value] of Object.entries(vars)) {
      this.el.style.setProperty(name, value);
    }
  }
}
