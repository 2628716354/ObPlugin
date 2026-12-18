/** 「整体配色」二级管理弹窗：新增 / 应用 / 存为我的 / 删除都在这里完成。 */
import { App } from "obsidian";
import { hideTooltip } from "../../../core/ui/tooltip";
import type { StyleSection } from "../core/types";
import { renderPaletteBody, type PaletteHost } from "./palette-block";

import { Modal } from "../../../core/ui/modal";
export class PaletteManageModal extends Modal {
  private disposeBody: (() => void) | null = null;

  constructor(
    app: App,
    private readonly sections: StyleSection[],
    private readonly host: PaletteHost,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-palette-modal");
    this.titleEl.setText("管理配色方案");
    this.disposeBody = renderPaletteBody(this.contentEl, this.sections, this.host);
  }

  onClose(): void {
    // 主面板每次应用方案都会重排，弹窗是独立 DOM，这里只需撤掉自己的订阅
    this.disposeBody?.();
    this.disposeBody = null;
    hideTooltip(this.contentEl.ownerDocument);
    this.contentEl.empty();
  }
}
