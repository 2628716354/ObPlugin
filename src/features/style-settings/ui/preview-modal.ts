/**
 * 「实时预览」弹窗：把原来占着半个主弹窗的预览搬出来，点工具栏的「预览」按钮才出现。
 *
 * 内容和主窗口一致 —— 用 Obsidian 自己的 MarkdownRenderer + 原生 `.markdown-preview-view`
 * 渲染示例笔记，样式全部由当前主题的 CSS 变量决定；所以主弹窗里改设置、这边立刻跟着变，
 * 不需要重渲染。
 */
import { App } from "obsidian";
import type { StyleSection } from "../core/types";
import { StyleSettingsPreview } from "./preview";

import { Modal } from "../../../core/ui/modal";
export class StyleSettingsPreviewModal extends Modal {
  private preview: StyleSettingsPreview | null = null;

  constructor(
    app: App,
    private readonly sections: StyleSection[],
  ) {
    super(app);
  }

  onOpen(): void {
    if (this.preview) return; // 同一实例重复 open 不重复渲染，避免两个 Markdown 组件抢滚动
    this.modalEl.addClass("obplugin-style-preview-modal");
    this.titleEl.setText("实时预览");
    this.preview = new StyleSettingsPreview(this.contentEl, this.sections);
    this.preview.update(this.sections);
  }

  onClose(): void {
    this.preview?.destroy();
    this.preview = null;
    this.contentEl.empty();
  }
}
