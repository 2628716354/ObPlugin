/**
 * GP复盘「上传操作截图」二级弹窗：从文件管理器选图，或直接拖入 / Ctrl/⌘+V 粘贴截图。
 *
 * 与压缩包导入同样把 `input[type=file]` 放在弹窗 DOM 内，由图标按钮在用户点击时触发
 * （单独挂在 body 的隐藏 input 在 Obsidian 里可能不弹系统文件框）。
 */
import type { App } from "obsidian";
import { createIconButton } from "../../core/ui/icon-button";
import { Modal } from "../../core/ui/modal";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "avif",
  "svg",
]);

/** 由文件名或 MIME 推断图片扩展名；非图片返回 null，统一存小写 jpg */
export function imageExtension(file: Pick<File, "name" | "type">): string | null {
  const fromName = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (IMAGE_EXTENSIONS.has(fromName)) return fromName === "jpeg" ? "jpg" : fromName;
  const fromMime = file.type.split("/")[1]?.toLowerCase() ?? "";
  if (IMAGE_EXTENSIONS.has(fromMime)) return fromMime === "jpeg" ? "jpg" : fromMime;
  return null;
}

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
      text: `为「${this.options.stockName}」上传操作截图，图片会存到 Obsidian 附件目录并嵌入目标复盘文件，方便日后回看。`,
    });

    const row = this.contentEl.createDiv({ cls: "obplugin-gp-screenshot-row" });
    const input = this.contentEl.ownerDocument.createElement("input");
    input.type = "file";
    input.className = "obplugin-gp-screenshot-input";
    input.accept = "image/*";
    input.multiple = true;
    this.contentEl.appendChild(input);

    createIconButton(row, {
      icon: "folder-open",
      tooltip: "从文件管理器选择图片（可多选）",
      baseClass: "clickable-icon",
      cls: "obplugin-gp-screenshot-pick",
      onClick: () => input.click(),
    });
    this.statusEl = row.createSpan({
      cls: "obplugin-gp-screenshot-status",
      text: "未选择图片",
    });
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      input.value = "";
      if (files.length > 0) this.accept(files);
    });

    this.contentEl.createEl("p", {
      cls: "obplugin-gp-screenshot-hint",
      text: "也可以把截图直接拖进此窗口，或复制截图后按 Ctrl/⌘+V 粘贴。",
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
    const images = files.filter((file) => imageExtension(file) !== null);
    if (images.length === 0) {
      this.statusEl.setText("只支持图片文件（png / jpg / webp 等）");
      return;
    }
    this.statusEl.setText(`已选 ${images.length} 张图片…`);
    this.close();
    this.options.onPick(images);
  }

  private bindDrop(): void {
    const target = this.modalEl;
    const clear = (): void => target.classList.remove("is-dragover");
    const onDragOver = (event: DragEvent): void => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      target.classList.add("is-dragover");
    };
    const onDragLeave = (event: DragEvent): void => {
      const next = event.relatedTarget as Node | null;
      if (!next || !target.contains(next)) clear();
    };
    const onDrop = (event: DragEvent): void => {
      event.preventDefault();
      clear();
      this.accept(Array.from(event.dataTransfer?.files ?? []));
    };
    target.addEventListener("dragover", onDragOver);
    target.addEventListener("dragleave", onDragLeave);
    target.addEventListener("drop", onDrop);
    this.cleanups.push(() => {
      target.removeEventListener("dragover", onDragOver);
      target.removeEventListener("dragleave", onDragLeave);
      target.removeEventListener("drop", onDrop);
      clear();
    });
  }

  private bindPaste(): void {
    const onPaste = (event: ClipboardEvent): void => {
      const data = event.clipboardData;
      if (!data) return;
      const files = Array.from(data.files ?? []);
      const images = files.filter((file) => imageExtension(file) !== null);
      if (images.length === 0) {
        for (const item of Array.from(data.items ?? [])) {
          if (item.kind !== "file") continue;
          const file = item.getAsFile();
          if (file && imageExtension(file)) images.push(file);
        }
      }
      if (images.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.accept(images);
    };
    this.modalEl.addEventListener("paste", onPaste, true);
    this.cleanups.push(() => this.modalEl.removeEventListener("paste", onPaste, true));
  }
}
