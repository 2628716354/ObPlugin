/**
 * 【导出 PDF 弹窗】
 * PDF 只有一个入口：命令「导出当前笔记为 PDF」打开这个弹窗，左边的「纸」是实时预览，
 * 右边集中放导出范围（当前笔记 / 合并链接子笔记 / 整个文件夹）与全部排版参数。
 * 参数改动即写回设置（下次打开沿用），并按新的纸张 / 页边距立刻重画纸面。
 *
 * 预览内容注入 **Shadow DOM**：打印 CSS 里全是 `h1` / `p` / `pre` 这类裸选择器，
 * 放进普通 div 会被 Obsidian 样式污染（反过来也会污染面板）；Shadow DOM 天然隔离，
 * 也避免 iframe 撞 CSP 与 data URI 限制。
 */
import { Modal } from "obsidian";
import type { App } from "obsidian";
import { errorMessage } from "../../../core/errors";
import { addActionButton } from "../../../core/ui/modal-actions";
import { enhanceTooltips } from "../../../core/ui/tooltip";
import { parseMarkdown } from "../markdown/parse";
import { ImageResolver } from "../images/resolve";
import { PDF_CSS, renderBlocks } from "../pdf/render";
import { mergedSections, type PdfChapter } from "../pdf/merge";
import {
  DEFAULT_PDF_SETTINGS,
  normalizePdfSettings,
  PDF_PAGE_MILLIMETERS,
  PDF_PAGE_SIZES,
  type PdfSettings,
} from "../pdf/options";
import type { MissingImageReport } from "../render/walk";

/** 导出范围：单篇 / 合并链接子笔记 / 文件夹内全部笔记（各生成一份） */
export type PdfExportScope = "single" | "merged" | "folder";

/** 重置图标（手写 SVG，不猜 Obsidian 的图标名） */
const RESET_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3 12a9 9 0 1 0 2.6-6.4"/>
  <path d="M3 4v5h5"/>
</svg>`;

/**
 * 各格式的预览样式（叠加在打印 CSS 之后，覆盖字体 / 标题 / 引用 / 表头）。
 * 三种格式的正文块是同一套，靠这些差异让「切格式」在左侧一眼看得出来。
 */
const FORMAT_PREVIEW_CSS: Record<ExportFormat, string> = {
  pdf: "",
  // Word 观感：中西文衬线、深蓝标题、浅蓝表头（与 docx builder 的默认样式接近）
  docx: `
.obplugin-pdf-page { font-family: "Times New Roman", "SimSun", "宋体", serif; font-size: 11pt; line-height: 1.5; color: #000; }
.obplugin-pdf-page h1, .obplugin-pdf-page h2, .obplugin-pdf-page h3, .obplugin-pdf-page h4 { color: #1f3864; }
.obplugin-pdf-page h1 { font-size: 20pt; }
.obplugin-pdf-page h2 { font-size: 16pt; }
.obplugin-pdf-page h3 { font-size: 14pt; }
.obplugin-pdf-page blockquote { border-left: 2px solid #1f3864; color: #333; }
.obplugin-pdf-page th { background: #dce6f1; }
`,
  // 阅读器观感：衬线正文、无表格线框感、引用改用斜体左侧细线、链接用强调色
  epub: `
.obplugin-pdf-page { font-family: Georgia, "Noto Serif CJK SC", "Songti SC", serif; font-size: 12.5pt; line-height: 1.85; color: #222; }
.obplugin-pdf-page h1 { font-size: 19pt; line-height: 1.4; }
.obplugin-pdf-page h2 { font-size: 16pt; }
.obplugin-pdf-page h3 { font-size: 14pt; }
.obplugin-pdf-page blockquote { border-left: 2px solid #ddd; color: #555; font-style: italic; }
.obplugin-pdf-page th { background: #f6f6f6; }
.obplugin-pdf-page a { color: #7c5cff; text-decoration: none; }
`,
  // 网页观感：无衬线、强调色链接、浅色表头，接近导出的单文件 HTML
  html: `
.obplugin-pdf-page { font-family: -apple-system, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 12pt; line-height: 1.75; color: #1f2328; }
.obplugin-pdf-page h1, .obplugin-pdf-page h2 { border-bottom: 1px solid #d8dee4; padding-bottom: 0.25em; }
.obplugin-pdf-page a { color: #0969da; text-decoration: none; }
.obplugin-pdf-page th { background: #f6f8fa; }
.obplugin-pdf-page code { background: #f6f8fa; border-radius: 4px; padding: 0.1em 0.3em; }
.obplugin-pdf-page pre { background: #f6f8fa; padding: 12px 14px; border-radius: 6px; }
`,
};

const SCOPE_ITEMS: Array<{ value: PdfExportScope; label: string }> = [
  { value: "single", label: "当前笔记" },
  { value: "merged", label: "当前笔记 + 链接子笔记" },
  { value: "folder", label: "文件夹内全部笔记" },
];

/** 导出格式：四种格式共用一个出口，切格式后下方参数随之变化 */
export type ExportFormat = "pdf" | "docx" | "epub" | "html";

const FORMAT_ITEMS: Array<{ value: ExportFormat; label: string }> = [
  { value: "pdf", label: "PDF" },
  { value: "docx", label: "DOCX（Word）" },
  { value: "epub", label: "EPUB（电子书）" },
  { value: "html", label: "HTML（单文件）" },
];

export interface PdfExportModalOptions {
  /** 当前笔记正文 */
  markdown: string;
  /** 当前笔记路径，用于解析相对路径图片 */
  filePath: string;
  /** 打开时默认选中的格式（三个导出命令各自预设一种） */
  format?: ExportFormat;
  /** 全局导出去向（弹窗左上角展示）：folder 为空表示每次弹另存为 */
  target: { folder: string; conflictMode: "overwrite" | "rename" };
  /** 已合并 front matter 的生效参数 */
  settings: PdfSettings;
  /** 表格增强全局默认；不传则预览不显示单表增强 */
  tableDefaults?: import("../../table-plus/export-meta").TablePlusDefaults;
  /** 参数变更时回写设置（调用方负责 saveSettings） */
  onSettingsChange: (settings: PdfSettings) => void;
  /** 收集合并章节（切换到合并范围时才调用） */
  collectMerged: () => Promise<{ chapters: PdfChapter[]; missing: MissingImageReport[] }>;
  /**
   * 点「导出」时按所选格式与范围触发对应流程。
   * 返回 true 表示已经导出（弹窗关闭）；false 表示用户在半路取消（弹窗保持打开，可改参数再导）。
   */
  onExport: (choice: { format: ExportFormat; scope: PdfExportScope }) => Promise<boolean>;
}

export class PdfExportModal extends Modal {
  private settings: PdfSettings;
  private exportScope: PdfExportScope = "single";
  private format: ExportFormat = "pdf";
  /** 右侧参数栏容器（切格式时整块重画） */
  private sideEl: HTMLElement | null = null;
  /** 预览内容容器（Shadow DOM 内） */
  private page: HTMLDivElement | null = null;
  /** 侧栏底部的状态行（章节数 / 缺图提示） */
  private hint: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly options: PdfExportModalOptions,
  ) {
    super(app);
    this.settings = normalizePdfSettings(options.settings);
    this.format = options.format ?? "pdf";
  }

  async onOpen(): Promise<void> {
    const { contentEl, modalEl } = this;
    modalEl.addClass("obplugin-pdf-export-modal");
    // 标题直接带上去向：导出 - E:\ · 同名覆盖
    this.titleEl.setText(`导出 - ${this.describeTarget()}`);
    contentEl.empty();

    // 左右两栏：内容容器必须是 modal-content 的子节点，
    // 直接给 contentEl 加类会和 Obsidian 的 `.modal-content { flex-direction: column }` 打架（会变成上下排列）
    const body = contentEl.createDiv("obplugin-pdf-export");
    this.buildPreview(body);
    const side = body.createDiv("obplugin-pdf-export-side");
    this.buildControls(side);

    // 点空白处收起所有自绘下拉（一个文档级监听，比每个下拉各挂一个干净）
    this.documentClick = (event) => {
      for (const dropdown of this.dropdowns) {
        if (!dropdown.wrapper.contains(event.target as Node)) dropdown.close();
      }
    };
    // Modal 不是 Component，拿不到 registerDomEvent：关闭时在 onClose 里显式摘掉
    document.addEventListener("click", this.documentClick);

    // 回车 = 点「导出」。监听必须挂在 document 上：打开弹窗后我们会主动 blur 掉控件，
    // 此时按键目标是 body，事件不会经过 modalEl，挂在弹窗上根本收不到
    this.keydown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.isComposing) return;
      if (!this.isTopmost()) return;
      // 下拉展开时把 Enter 留给下拉自己
      if (this.dropdowns.some((item) => item.wrapper.getAttribute("data-open") === "true")) return;
      event.preventDefault();
      this.triggerExport();
    };
    document.addEventListener("keydown", this.keydown);

    enhanceTooltips(modalEl);

    // 弹窗会自动聚焦第一个可聚焦控件（现在是「导出格式」下拉），一进来就顶着一圈焦点框很像「坏了」。
    // 把焦点从控件上摘掉，交给弹窗容器，键盘用户按 Tab 仍从第一项开始。
    window.setTimeout(() => {
      const active = document.activeElement as HTMLElement | null;
      if (active && active !== document.body && modalEl.contains(active)) active.blur();
    }, 0);

    // 先让弹窗画出首帧，再解析/渲染正文：大笔记的 mdast 解析与图片转 base64 都是同步活，
    // 塞在同一个任务里会让弹窗「等半天」才出现
    window.setTimeout(() => void this.renderPreview(), 0);
  }

  /** 触发导出：底部按钮与 Enter 键共用；导出进行中再按不会重复触发 */
  private triggerExport(): void {
    if (this.exporting) return;
    this.exporting = true;

    const choice = { format: this.format, scope: this.exportScope };
    // 只有真的导出成功才关弹窗：用户在系统「另存为」里点取消时保持打开，可改参数再导
    void this.options.onExport(choice).then(
      (done) => {
        this.exporting = false;
        if (done) this.close();
      },
      () => {
        this.exporting = false;
      },
    );
  }

  /** 自己是不是最上层弹窗（上面盖着别的弹窗时不要抢 Enter） */
  private isTopmost(): boolean {
    const containers = Array.from(document.querySelectorAll(".modal-container"));
    const own = this.modalEl.closest(".modal-container");
    return !own || containers[containers.length - 1] === own;
  }

  /** 标题里的去向文案：保存位置 + 同名处理，尽量短 */
  private describeTarget(): string {
    const { folder, conflictMode } = this.options.target;
    const where = folder.trim() ? folder.trim() : "每次询问保存位置";
    const conflict = conflictMode === "overwrite" ? "同名覆盖" : "同名加序号";
    return `${where} · ${conflict}`;
  }

  onClose(): void {
    if (this.documentClick) document.removeEventListener("click", this.documentClick);
    this.documentClick = null;
    if (this.keydown) document.removeEventListener("keydown", this.keydown);
    this.keydown = null;
    this.dropdowns.length = 0;
    this.contentEl.empty();
  }

  /**
   * 「恢复默认」图标按钮：固定放在参数栏标题行的右上角。
   * 不挂到 Obsidian 的标题栏 —— 那个 header 是宿主结构，不同版本里创建时机与类名不保证，
   * 之前挂过去时按钮会悄悄不出现；这里的 DOM 完全由自己掌控。
   */
  private mountResetButton(): void {
    if (!this.resetSlot) return;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "obplugin-icon-btn";
    // 不进 Tab 序列：弹窗打开时会自动聚焦第一个可聚焦元素，这个图标一进来就带着焦点框「亮着」；
    // 鼠标点击不受 tabindex 影响，功能照常
    button.tabIndex = -1;
    button.setAttribute("data-tip", "恢复默认排版参数");
    button.innerHTML = RESET_ICON;
    button.addEventListener("click", () => this.resetHandler?.());
    this.resetSlot.appendChild(button);
  }

  /* ============================ 左侧预览 ============================ */

  private styleEl: HTMLStyleElement | null = null;
  /** 外层「纸」容器（EPUB 预览要去掉纸的白底与投影） */
  private hostEl: HTMLElement | null = null;

  private buildPreview(container: HTMLElement): void {
    const scroll = container.createDiv("obplugin-pdf-preview-scroll");
    const host = scroll.createDiv("obplugin-pdf-preview-page");
    this.hostEl = host;
    const shadow = host.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    shadow.appendChild(style);
    this.styleEl = style;

    const page = document.createElement("div");
    page.className = "obplugin-pdf-page";
    shadow.appendChild(page);
    this.page = page;
    this.applyPreviewStyle();
    this.applyGeometry();
  }

  /**
   * 按当前格式换预览样式：三种格式的正文块相同，但排版观感明显不同，
   * 这样切格式时左侧能看出区别（PDF 打印排版 / Word 观感 / 阅读器观感）。
   */
  private applyPreviewStyle(): void {
    if (!this.styleEl) return;
    const extra = FORMAT_PREVIEW_CSS[this.format];
    // EPUB / HTML 是流式排版，不要纸的白底（外层投影另由 is-epub 类去掉）
    const background = this.format === "epub" || this.format === "html" ? "transparent" : "#fff";
    this.styleEl.textContent = `${PDF_CSS}\n${extra}\n.obplugin-pdf-page { background: ${background}; }`;
    this.hostEl?.classList.toggle("is-epub", this.format === "epub" || this.format === "html");
  }

  /** 纸张宽度与页边距直接按毫米画，改参数立刻生效（不用重新渲染正文） */
  private applyGeometry(): void {
    if (!this.page) return;

    if (this.format === "epub" || this.format === "html") {
      // 电子书 / 网页没有纸张概念：按阅读宽度自适应，留出正文边距
      this.page.style.width = "min(100%, 760px)";
      this.page.style.padding = "28px 32px";
      return;
    }

    if (this.format === "docx") {
      // Word 默认 A4 + 2.54cm 边距，与 PDF 的自定义参数无关
      this.page.style.width = `${PDF_PAGE_MILLIMETERS.A4.width}mm`;
      this.page.style.padding = "25.4mm";
      return;
    }

    const { width } = PDF_PAGE_MILLIMETERS[this.settings.pageSize];
    this.page.style.width = `${width}mm`;
    this.page.style.padding = `${this.settings.margin}mm`;
  }

  private async renderPreview(): Promise<void> {
    if (!this.page) return;

    if (this.format === "pdf" && this.exportScope === "merged") {
      this.page.textContent = "正在收集链接到的笔记…";
      try {
        const { chapters, missing } = await this.options.collectMerged();
        this.page.innerHTML = mergedSections(chapters).join("\n") || "<p>（空笔记）</p>";
        this.setHint(`合并 ${chapters.length} 篇`, missing.length);
      } catch (error) {
        console.error("[obplugin] 合并预览失败", error);
        this.page.textContent = `预览失败：${errorMessage(error)}`;
      }
      return;
    }

    this.page.textContent = "正在生成预览…";
    try {
      const tree = parseMarkdown(this.options.markdown);
      const resolver = new ImageResolver(this.app, this.options.filePath);
      const { blocks, missing } = await renderBlocks(tree, resolver, {
        markdown: this.options.markdown,
        defaults: this.options.tableDefaults ?? {
          enabled: false,
          zebra: false,
          compact: false,
          threeLine: false,
          stickyHeader: false,
          freezeFirstColumn: false,
        },
      });
      this.page.innerHTML = blocks.join("\n") || "<p>（空笔记）</p>";
      this.setHint(this.describePreview(), missing.length);
    } catch (error) {
      console.error("[obplugin] 生成 PDF 预览失败", error);
      this.page.textContent = `预览失败：${errorMessage(error)}`;
    }
  }

  /** 状态行文案：说明当前预览对应哪种格式 / 范围 */
  private describePreview(): string {
    if (this.format === "docx") return "DOCX 近似预览（Word 排版以导出结果为准）";
    if (this.format === "epub") return "EPUB 近似预览（阅读器排版以导出结果为准）";
    if (this.format === "html") return "HTML 单文件近似预览（浏览器排版以导出结果为准）";
    return this.exportScope === "folder" ? "文件夹：预览仅显示当前笔记" : "当前笔记";
  }

  /** 侧栏提示：显示当前范围概况与未嵌入图片数 */
  private setHint(text: string, missing: number): void {
    if (!this.hint) return;
    this.hint.textContent = missing > 0 ? `${text} · ${missing} 张图片未能嵌入` : text;
    this.hint.toggleAttribute("data-warn", missing > 0);
  }

  /* ============================ 右侧参数 ============================ */

  private buildControls(side: HTMLElement): void {
    this.sideEl = side;
    this.renderSections();
  }

  /**
   * 按当前格式重建右侧参数：切格式时整块重画，
   * 避免上一个格式的控件（页面尺寸、页脚等）残留在这里。
   */
  private renderSections(): void {
    const side = this.sideEl;
    if (!side) return;

    side.empty();
    // 旧控件已丢弃，下拉句柄与重置回调一起重置，避免指向游离节点
    this.dropdownLabels.length = 0;
    this.dropdowns.length = 0;
    this.resetSlot = null;
    this.resetHandler = null;

    const head = side.createDiv("obplugin-pdf-export-side-head");
    head.createSpan({
      cls: "obplugin-pdf-export-side-title",
      text: this.format === "pdf" ? "排版参数" : "导出选项",
    });
    if (this.format === "pdf") {
      this.resetSlot = head.createDiv("obplugin-pdf-export-reset-slot");
      this.mountResetButton();
    }

    // 导出格式：PDF / DOCX / EPUB 共用同一个出口，切格式后下方参数随格式变化
    side.createDiv({ cls: "obplugin-pdf-export-label", text: "导出格式" });
    this.selectDropdown(
      side,
      FORMAT_ITEMS.map((item) => item.label),
      () => FORMAT_ITEMS.find((item) => item.value === this.format)?.label ?? "",
      (index) => {
        this.format = FORMAT_ITEMS[index].value;
        this.renderSections();
        // 正文块相同，只换样式与纸张几何，不重新解析渲染
        this.applyPreviewStyle();
        this.applyGeometry();
        void this.renderPreview();
      },
    );

    if (this.format === "pdf") this.buildPdfSections(side);
    else this.buildTextFormatSections(side);

    this.hint = side.createDiv("obplugin-pdf-export-hint");

    const actions = side.createDiv("obplugin-pdf-export-actions");
    addActionButton(actions, {
      cls: "obplugin-btn mod-cta",
      text: "导出",
      onClick: () => this.triggerExport(),
    });
  }

  /** PDF 的全部参数 */
  private buildPdfSections(side: HTMLElement): void {
    // 导出范围
    side.createDiv({ cls: "obplugin-pdf-export-label", text: "导出范围" });
    this.selectDropdown(
      side,
      SCOPE_ITEMS.map((item) => item.label),
      () => SCOPE_ITEMS.find((item) => item.value === this.exportScope)?.label ?? "",
      (index) => {
        this.exportScope = SCOPE_ITEMS[index].value;
        void this.renderPreview();
      },
    );

    // 纸张尺寸
    side.createDiv({ cls: "obplugin-pdf-export-label", text: "纸张尺寸" });
    this.selectDropdown(
      side,
      [...PDF_PAGE_SIZES],
      () => this.settings.pageSize,
      (index) => this.patch({ pageSize: PDF_PAGE_SIZES[index] }),
    );

    // 页边距（毫米）
    side.createDiv({ cls: "obplugin-pdf-export-label", text: "页边距（毫米）" });
    const marginInput = side.createEl("input", {
      cls: "obplugin-input",
      type: "number",
      attr: { min: "0", max: "60", step: "1" },
    });
    marginInput.value = String(this.settings.margin);
    marginInput.addEventListener("change", () => {
      this.patch({ margin: marginInput.value });
      marginInput.value = String(this.settings.margin);
    });

    // 打印背景
    side.createDiv({ cls: "obplugin-pdf-export-label", text: "打印背景" });
    const backgroundRow = side.createDiv("obplugin-switch-row");
    const switchLabel = backgroundRow.createEl("label", { cls: "obplugin-switch" });
    const backgroundInput = switchLabel.createEl("input", { type: "checkbox" });
    backgroundInput.checked = this.settings.printBackground;
    switchLabel.createEl("span", { cls: "obplugin-slider" });
    backgroundInput.addEventListener("change", () => {
      this.patch({ printBackground: backgroundInput.checked });
    });

    // 页眉 / 页脚模板
    side.createDiv({ cls: "obplugin-pdf-export-label", text: "页眉" });
    const headerInput = side.createEl("input", {
      cls: "obplugin-input",
      type: "text",
      attr: { placeholder: "留空 = 不打印，例如：{title}" },
    });
    headerInput.value = this.settings.header;
    headerInput.addEventListener("change", () => this.patch({ header: headerInput.value }));

    side.createDiv({ cls: "obplugin-pdf-export-label", text: "页脚" });
    const footerInput = side.createEl("input", {
      cls: "obplugin-input",
      type: "text",
      attr: { placeholder: "留空 = 不打印，例如：第 {page} 页 / 共 {total} 页" },
    });
    footerInput.value = this.settings.footer;
    footerInput.addEventListener("change", () => this.patch({ footer: footerInput.value }));

    const help = side.createEl("div", {
      cls: "obplugin-pdf-export-help",
      text: "占位符：{title} 标题、{page} 页码、{total} 总页数、{date} 日期",
    });
    help.setAttribute("data-tip", "参数改动立即保存，下次打开沿用；单篇笔记也可在 front matter 里覆盖");

    // 恢复默认：清空全部排版参数，并同步输入框与下拉显示
    this.resetHandler = () => {
      this.patch({ ...DEFAULT_PDF_SETTINGS });
      headerInput.value = this.settings.header;
      footerInput.value = this.settings.footer;
      marginInput.value = String(this.settings.margin);
      backgroundInput.checked = this.settings.printBackground;
      this.refreshDropdownLabels();
    };
  }

  /** DOCX / EPUB / HTML：没有排版参数，只说明各自的打包行为 */
  private buildTextFormatSections(side: HTMLElement): void {
    if (this.format === "epub") {
      side.createEl("div", {
        cls: "obplugin-pdf-export-help",
        text: "EPUB 会递归收录 [[笔记]] / ![[笔记]] / [文字](笔记.md) 链接到的子笔记，合并成一本书：图片内嵌、标题生成全书目录、笔记之间的链接可互相跳转。",
      });
      return;
    }

    if (this.format === "html") {
      side.createEl("div", {
        cls: "obplugin-pdf-export-help",
        text: "HTML 单文件会把正文、图片、CSS 全部打包进一个 .html，可直接用浏览器打开或分享；图片转 data URI，[[#标题]] 变成页内跳转。",
      });
      return;
    }

    side.createEl("div", {
      cls: "obplugin-pdf-export-help",
      text: "DOCX 使用 Word 原生编号列表与内嵌图片，没有纸张 / 页边距这类排版参数。",
    });
  }

  /** 已创建的自绘下拉：刷新按钮文字用（「恢复默认」后同步显示） */
  private readonly dropdownLabels: Array<() => void> = [];
  /** 「恢复默认」的动作（输入框句柄在 buildControls 里，这里只留回调） */
  private resetHandler: (() => void) | null = null;
  /** 参数栏标题行右侧的重置图标占位（拿不到弹窗标题栏时用） */
  private resetSlot: HTMLElement | null = null;
  /** 文档级点击监听（onClose 里摘掉） */
  private documentClick: ((event: MouseEvent) => void) | null = null;
  /** 弹窗内 Enter = 点「导出」 */
  private keydown: ((event: KeyboardEvent) => void) | null = null;
  /** 导出进行中（防止连按 Enter 重复导出） */
  private exporting = false;
  /** 自绘下拉的收起句柄（文档级点击时统一收起） */
  private readonly dropdowns: Array<{ wrapper: HTMLElement; close: () => void }> = [];

  /**
   * 自绘下拉（与设置面板同款样式）：items 是展示文案，label 惰性取当前值，
   * 选中回调只回传下标，选完自动收起并刷新文字。
   */
  private selectDropdown(
    container: HTMLElement,
    items: string[],
    label: () => string,
    onPick: (index: number) => void,
  ): void {
    const wrapper = container.createDiv("obplugin-dropdown");
    const button = wrapper.createEl("button", { cls: "obplugin-dropdown-btn", type: "button" });
    const text = button.createEl("span", { text: label() });
    button.createEl("span", { cls: "obplugin-caret" });
    const menu = wrapper.createDiv("obplugin-dropdown-menu");
    menu.style.display = "none";

    const refresh = (): void => {
      text.setText(label());
    };
    this.dropdownLabels.push(refresh);

    const setOpen = (open: boolean): void => {
      wrapper.setAttribute("data-open", String(open));
      menu.style.display = open ? "flex" : "none";
    };
    this.dropdowns.push({ wrapper, close: () => setOpen(false) });

    button.addEventListener("click", () => setOpen(wrapper.getAttribute("data-open") !== "true"));

    items.forEach((item, index) => {
      const option = menu.createEl("button", {
        cls: "obplugin-dropdown-item",
        type: "button",
        text: item,
      });
      option.addEventListener("click", () => {
        onPick(index);
        refresh();
        setOpen(false);
      });
    });

    // 点空白处由 onOpen 里的文档级监听统一收起
  }

  private refreshDropdownLabels(): void {
    for (const refresh of this.dropdownLabels) refresh();
  }

  /** 参数改动：规整 → 写回设置 → 重画纸面几何 */
  private patch(partial: Partial<Record<keyof PdfSettings, unknown>>): void {
    this.settings = normalizePdfSettings({ ...this.settings, ...partial });
    this.applyGeometry();
    this.options.onSettingsChange(this.settings);
  }
}

