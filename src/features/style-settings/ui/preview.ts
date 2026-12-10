/**
 * 样式设置的「真实预览」。
 *
 * 不复制主题算法、不派生颜色、不伪造文件树：直接用 Obsidian 自己的 MarkdownRenderer
 * 渲染示例笔记。样式的唯一来源是当前主题的 CSS 变量（store 写入
 * #css-settings-manager 后全局生效），所以左侧改任意设置，这里和主窗口同步变化。
 * 示例按内容分组的标题（含主题自带序号）逐条生成，见 core/preview-samples。
 */
import { Component, MarkdownRenderer } from "obsidian";
import { buildPreviewMarkdown } from "../core/preview-samples";
import type { StyleSection } from "../core/types";

export class StyleSettingsPreview {
  readonly el: HTMLElement;
  private readonly caption: HTMLElement;
  private readonly doc: HTMLElement;
  private readonly component = new Component();
  private destroyed = false;

  constructor(parent: HTMLElement, sections: StyleSection[]) {
    this.component.load();
    this.el = parent.createDiv({ cls: "obplugin-style-preview" });
    const bar = this.el.createDiv({ cls: "obplugin-style-preview-bar" });
    this.caption = bar.createSpan({
      cls: "obplugin-style-preview-caption",
      text: "实时预览",
    });
    bar.createSpan({
      cls: "obplugin-style-preview-hint",
      text: "主题真实渲染 · 用例序号与设置列表一致",
    });

    // 用 Obsidian 原生 class，主题里的 .markdown-preview-view 规则会直接命中。
    // 它本身就带 `overflow-y:auto`；不要再套一层滚动 div —— 两级滚动容器会轮流
    // 接管滚轮事件，表现就是「有时滚动顺滑、有时一卡一卡」。
    this.doc = this.el.createDiv({
      cls: "markdown-preview-view markdown-rendered obplugin-style-preview-doc",
    });

    // MarkdownRenderer 本身是异步的，不会挡住首帧；不要再额外延迟到下一帧，
    // 否则弹窗被立刻关掉 / 重复打开时会留下永远空着的预览区。
    void MarkdownRenderer.renderMarkdown(
      buildPreviewMarkdown(sections),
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
  }

  /** 弹窗关闭时卸载渲染组件，避免 Obsidian 持有已销毁的 DOM。 */
  destroy(): void {
    this.destroyed = true;
    this.component.unload();
  }

  /** 值变更时调用：样式本来就随 CSS 变量走，这里只更新标题上的主题名。 */
  update(sections: StyleSection[]): void {
    const names = sections.map((section) => section.name).filter(Boolean);
    this.caption.setText(names.length ? `实时预览 · ${names.join("、")}` : "实时预览");
  }
}
