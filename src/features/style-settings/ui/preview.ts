/**
 * 样式设置右侧的「真实预览」。
 *
 * 不复制主题算法、不派生颜色、不伪造文件树：直接用 Obsidian 自己的 MarkdownRenderer
 * 渲染一段示例笔记。样式的唯一来源是当前主题的 CSS 变量（store 写入
 * #css-settings-manager 后全局生效），所以左侧改任意设置，这里和主窗口同步变化。
 */
import { Component, MarkdownRenderer } from "obsidian";
import type { StyleSection } from "../core/types";

const SAMPLE_MARKDOWN = [
  "# 把重要的内容留下来",
  "",
  "这是**加粗文字**，这是*斜体文字*，还有值得记住的==高亮==。",
  "",
  "> [!note] 灵感",
  "> 每一种颜色，都让同一篇笔记有了不同的气质。",
  "",
  "## 今日灵感",
  "",
  "尝试将主色用于强调，辅助色用于装饰，让文字和背景保持清楚的层次。",
  "",
  "- [x] 整理今天的笔记",
  "- [ ] 完成一个小目标",
  "- [ ] 给新的想法留一点空间",
  "",
  "1. 记录一个想法",
  "2. 连接已有的知识",
  "",
  "```css",
  "--accent: var(--interactive-accent);",
  "--background: var(--background-primary);",
  "```",
  "",
  "| 场景 | 建议 |",
  "| --- | --- |",
  "| 正文 | 保持足够对比度 |",
  "| 强调 | 只用一种主色 |",
  "",
].join("\n");

export class StyleSettingsPreview {
  readonly el: HTMLElement;
  private readonly caption: HTMLElement;
  private readonly doc: HTMLElement;
  private readonly component = new Component();
  private renderFrame = 0;
  private destroyed = false;

  constructor(parent: HTMLElement) {
    this.component.load();
    this.el = parent.createDiv({ cls: "obplugin-style-preview" });
    const bar = this.el.createDiv({ cls: "obplugin-style-preview-bar" });
    this.caption = bar.createSpan({
      cls: "obplugin-style-preview-caption",
      text: "实时预览",
    });
    bar.createSpan({
      cls: "obplugin-style-preview-hint",
      text: "主题真实渲染 · 随左侧设置变化",
    });

    const scroller = this.el.createDiv({ cls: "obplugin-style-preview-scroller" });
    // 用 Obsidian 原生 class，主题里的 .markdown-preview-view 规则会直接命中。
    this.doc = scroller.createDiv({
      cls: "markdown-preview-view markdown-rendered obplugin-style-preview-doc",
    });

    // 渲染放下一帧：弹窗外壳先上屏，Markdown + 主题样式解析不阻塞打开动画。
    this.renderFrame = window.requestAnimationFrame(() => {
      this.renderFrame = 0;
      if (this.destroyed) return;
      void MarkdownRenderer.renderMarkdown(
        SAMPLE_MARKDOWN,
        this.doc,
        "",
        this.component,
      ).catch(() => {
        if (this.destroyed) return;
        this.doc.createDiv({
          cls: "obplugin-style-preview-error",
          text: "预览渲染失败，请更新 Obsidian 后重试。",
        });
      });
    });
  }

  /** 弹窗关闭时卸载渲染组件，避免 Obsidian 持有已销毁的 DOM。 */
  destroy(): void {
    this.destroyed = true;
    if (this.renderFrame) window.cancelAnimationFrame(this.renderFrame);
    this.renderFrame = 0;
    this.component.unload();
  }

  /** 值变更时调用：样式本来就随 CSS 变量走，这里只更新标题上的主题名。 */
  update(sections: StyleSection[]): void {
    const names = sections.map((section) => section.name).filter(Boolean);
    this.caption.setText(names.length ? `实时预览 · ${names.join("、")}` : "实时预览");
  }
}
