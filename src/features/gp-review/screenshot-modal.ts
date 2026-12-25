/**
 * GP复盘「上传操作截图」二级弹窗：从文件管理器选图，或直接拖入 / Ctrl/⌘+V 粘贴截图。
 *
 * 与压缩包导入同样把 `input[type=file]` 放在弹窗 DOM 内，由图标按钮在用户点击时触发
 * （单独挂在 body 的隐藏 input 在 Obsidian 里可能不弹系统文件框）。
 */
import type { App } from "obsidian";
import { bindFileDrop, clipboardFiles } from "../../core/ui/file-drop";
import { createIconButton } from "../../core/ui/icon-button";
import { Modal } from "../../core/ui/modal";
import { imageExtension } from "./screenshot";

export { imageExtension } from "./screenshot";

export interface GpScreenshotModalOptions {
  stockName: string;
  onPick: (files: File[]) => void;
}

export class GpScreenshotModal extends Modal {
  private statusEl!: HTMLElement;
  private cleanups: Array<() => void> = [];

  constructor(
    app: App,
    private readonly options: GpScreenshotModalOptions,
  ) {
    super(app);
    this.modalEl.classList.add("obplugin-gp-screenshot-modal");
  }

  onOpen(): void {
    this.titleEl.setText("上传操作截图");
    this.contentEl.createEl("p", {
      text: `为「${this.options.stockName}」上传一张操作截图，图片会存到 Obsidian 附件目录并以 |500 宽度嵌入目标复盘文件，方便日后回看。`,
    });

    const row = this.contentEl.createDiv({ cls: "obplugin-gp-screenshot-row" });
    const input = this.contentEl.ownerDocument.createElement("input");
    input.type = "file";
    input.className = "obplugin-gp-screenshot-input";
    input.accept = "image/*";
    this.contentEl.appendChild(input);

    createIconButton(row, {
      icon: "folder-open",
      tooltip: "从文件管理器选择一张图片",
      baseClass: "clickable-icon",
      cls: "obplugin-gp-screenshot-pick",
      onClick: () => input.click(),
    });
    this.statusEl = row.createSpan({
      cls: "obplugin-gp-screenshot-status",
      text: "未选择图片（仅上传一张）",
    });
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      input.value = "";
      if (files.length > 0) this.accept(files);
    });

    this.contentEl.createEl("p", {
      cls: "obplugin-gp-screenshot-hint",
      text: "也可以把一张截图直接拖进此窗口，或复制截图后按 Ctrl/⌘+V 粘贴。",
    });

    this.bindDrop();
    this.bindPaste();
  }

  onClose(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.contentEl.empty();
  }

  private accept(files: readonly File[]): void {
    const image = files.find((file) => imageExtension(file) !== null);
    if (!image) {
      this.statusEl.setText("只支持图片文件（png / jpg / webp 等）");
      return;
    }
    this.statusEl.setText(`已选 ${image.name}，正在上传…`);
    this.close();
    this.options.onPick([image]);
  }

  private bindDrop(): void {
    this.cleanups.push(bindFileDrop(this.modalEl, (files) => this.accept(files)));
  }

  private bindPaste(): void {
    const onPaste = (event: ClipboardEvent): void => {
      const images = clipboardFiles(event.clipboardData).filter(
        (file) => imageExtension(file) !== null,
      );
      if (images.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.accept(images);
    };
    this.modalEl.addEventListener("paste", onPaste, true);
    this.cleanups.push(() => this.modalEl.removeEventListener("paste", onPaste, true));
  }
}
