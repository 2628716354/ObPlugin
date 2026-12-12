/**
 * 【PDF 排版预览】
 * 按当前 PDF 参数（纸张 / 页边距）把正文渲染成一张「纸」，所见即所得地检查排版，
 * 确认无误再导出。渲染直接用打印用的那份 HTML 与 CSS，不另写一套预览样式。
 *
 * 内容注入 **Shadow DOM**：打印 CSS 里全是 `h1` / `p` / `pre` 这类裸选择器，
 * 放进普通 div 会被 Obsidian 的样式污染（反过来也会污染设置面板），
 * Shadow DOM 天然隔离，既不用拼前缀也不用 iframe（iframe 会撞 CSP 与 data URI 限制）。
 */
import { Modal } from "obsidian";
import type { App } from "obsidian";
import { errorMessage } from "../../../core/errors";
import { parseMarkdown } from "../markdown/parse";
import { ImageResolver } from "../images/resolve";
import { PDF_CSS, renderBlocks } from "../pdf/render";
import { PDF_PAGE_MILLIMETERS, type PdfSettings } from "../pdf/options";

export interface PdfPreviewOptions {
  /** 笔记正文（已读出的 markdown） */
  markdown: string;
  /** 笔记路径，用于解析相对路径图片 */
  filePath: string;
  title: string;
  /** 这一篇实际生效的 PDF 参数（已合并 front matter） */
  settings: PdfSettings;
  /** 点「导出 PDF」时的动作，由调用方决定（弹窗只负责关掉自己） */
  onExport: () => void;
}

export class PdfPreviewModal extends Modal {
  constructor(
    app: App,
    private readonly options: PdfPreviewOptions,
  ) {
    super(app);
  }

  async onOpen(): Promise<void> {
    const { contentEl, modalEl } = this;
    modalEl.addClass("obplugin-pdf-preview-modal");
    contentEl.empty();
    contentEl.addClass("obplugin-pdf-preview");

    const { settings } = this.options;
    const toolbar = contentEl.createDiv("obplugin-pdf-preview-toolbar");
    toolbar.createSpan({
      cls: "obplugin-pdf-preview-meta",
      text: `${settings.pageSize} · 页边距 ${settings.margin}mm`,
    });
    const exportButton = toolbar.createEl("button", {
      cls: "obplugin-btn obplugin-btn--small",
      text: "导出 PDF",
    });
    exportButton.addEventListener("click", () => {
      this.close();
      this.options.onExport();
    });

    const scroll = contentEl.createDiv("obplugin-pdf-preview-scroll");
    const host = scroll.createDiv("obplugin-pdf-preview-page");
    // Attach Shadow：打印样式与 Obsidian 样式互不影响
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `${PDF_CSS}\n.obplugin-pdf-page { background: #fff; }`;
    shadow.appendChild(style);

    const page = document.createElement("div");
    page.className = "obplugin-pdf-page";
    const { width } = PDF_PAGE_MILLIMETERS[settings.pageSize];
    page.style.width = `${width}mm`;
    page.style.padding = `${settings.margin}mm`;
    page.textContent = "正在生成预览…";
    shadow.appendChild(page);

    try {
      const tree = parseMarkdown(this.options.markdown);
      const resolver = new ImageResolver(this.app, this.options.filePath);
      const { blocks, missing } = await renderBlocks(tree, resolver);
      page.innerHTML = blocks.join("\n") || "<p>（空笔记）</p>";
      if (missing.length > 0) {
        const warn = toolbar.createSpan({
          cls: "obplugin-pdf-preview-warn",
          text: `${missing.length} 张图片未能嵌入`,
        });
        warn.setAttribute("data-tip", "这些图片在 PDF 里会显示为【图片缺失】占位文字");
      }
    } catch (error) {
      console.error("[obplugin] 生成 PDF 预览失败", error);
      page.textContent = `预览失败：${errorMessage(error)}`;
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
