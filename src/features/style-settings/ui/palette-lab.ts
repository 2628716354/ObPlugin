/** 配色实验室弹窗：基础色推导、锁定/自动、对比度与实时预览。 */
import { App, ButtonComponent, Modal } from "obsidian";
import {
  contrastReport,
  deriveCounterpart,
  generatePaletteValues,
  listColorTargets,
  normalizePaletteLabState,
  type ColorTarget,
  type PaletteBase,
  type PaletteMode,
} from "../core/palette";
import type { StyleSettingsRuntime } from "../runtime";
import { StyleSettingsExportModal } from "./import-export";

const BASE_LABELS: Array<[keyof PaletteBase, string]> = [
  ["primary", "主色"],
  ["accent", "辅助色"],
  ["background", "背景"],
  ["text", "主要文字"],
];

export class PaletteLabModal extends Modal {
  private mode: PaletteMode;
  private state;
  private applyTimer = 0;
  private previewEl: HTMLElement | null = null;
  private contrastEl: HTMLElement | null = null;
  private targetsEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;

  constructor(
    app: App,
    private readonly runtime: StyleSettingsRuntime,
  ) {
    super(app);
    this.state = normalizePaletteLabState(runtime.labState);
    this.mode = document.body.classList.contains("theme-dark") ? "dark" : "light";
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-palette-lab-modal");
    this.titleEl.setText("配色实验室");
    this.render();
  }

  onClose(): void {
    window.clearTimeout(this.applyTimer);
    this.contentEl.empty();
    this.previewEl = null;
    this.contrastEl = null;
    this.targetsEl = null;
    this.statusEl = null;
  }

  private render(): void {
    this.contentEl.empty();
    this.renderModeSwitch();
    this.renderBaseControls();
    this.renderActions();
    this.contrastEl = this.contentEl.createDiv({ cls: "obplugin-palette-lab-contrast" });
    this.updateContrast();

    this.contentEl.createDiv({
      cls: "obplugin-palette-lab-section-title",
      text: "颜色项（点击「自动 / 锁定」决定是否跟随基础色）",
    });
    this.targetsEl = this.contentEl.createDiv({ cls: "obplugin-palette-lab-targets" });
    this.renderTargets();

    this.contentEl.createDiv({
      cls: "obplugin-palette-lab-section-title",
      text: "实时预览",
    });
    this.previewEl = this.renderPreview();
    this.updatePreview();
  }

  private renderModeSwitch(): void {
    const bar = this.contentEl.createDiv({ cls: "obplugin-palette-lab-modes" });
    for (const mode of ["light", "dark"] as const) {
      const button = bar.createEl("button", {
        text: mode === "light" ? "亮色" : "暗色",
        cls: mode === this.mode ? "is-active" : "",
      });
      button.addEventListener("click", () => {
        if (this.mode === mode) return;
        this.mode = mode;
        this.render();
      });
    }
  }

  private renderBaseControls(): void {
    this.contentEl.createDiv({
      cls: "obplugin-palette-lab-section-title",
      text: `基础色 · ${this.mode === "light" ? "亮色" : "暗色"}（其余颜色自动推导）`,
    });
    const grid = this.contentEl.createDiv({ cls: "obplugin-palette-lab-base" });
    for (const [key, title] of BASE_LABELS) {
      const item = grid.createDiv({ cls: "obplugin-palette-lab-base-item" });
      item.createSpan({ cls: "obplugin-palette-lab-base-name", text: title });
      const input = item.createEl("input", {
        cls: "obplugin-palette-lab-color-input",
        attr: { type: "color", "aria-label": title },
      }) as HTMLInputElement;
      input.value = this.state.base[this.mode][key];
      input.addEventListener("input", () => {
        this.state.base[this.mode][key] = input.value;
        this.runtime.setLabState(this.state);
        this.updatePreview();
        this.updateContrast();
        this.scheduleApply();
      });
      item.createSpan({
        cls: "obplugin-palette-lab-base-hex",
        text: this.state.base[this.mode][key],
      });
    }
  }

  private renderActions(): void {
    const actions = this.contentEl.createDiv({ cls: "obplugin-palette-lab-actions" });
    new ButtonComponent(actions)
      .setButtonText("从当前主题取色")
      .onClick(() => {
        this.pickFromTheme();
        this.runtime.setLabState(this.state);
        this.render();
        this.applyNow();
      });
    new ButtonComponent(actions)
      .setButtonText(`生成对应的${this.mode === "light" ? "暗色" : "亮色"}`)
      .onClick(() => {
        const other: PaletteMode = this.mode === "light" ? "dark" : "light";
        this.state.base[other] = deriveCounterpart(this.state.base[this.mode], this.mode, other);
        this.runtime.setLabState(this.state);
        this.mode = other;
        this.render();
        this.applyNow();
      });
    new ButtonComponent(actions)
      .setButtonText("生成并应用")
      .setCta()
      .onClick(() => this.applyNow());
    new ButtonComponent(actions)
      .setButtonText("全部恢复自动")
      .onClick(() => this.resetGenerated());
    new ButtonComponent(actions)
      .setButtonText("导出 JSON")
      .onClick(() => {
        new StyleSettingsExportModal(this.app, "配色实验室", { ...this.runtime.store.values }).open();
      });
    this.statusEl = this.contentEl.createDiv({ cls: "obplugin-palette-lab-status" });
    this.statusEl.setText(
      `共识别 ${listColorTargets(this.runtime.sections, this.runtime.store.values).length} 个颜色项，已锁定 ${this.state.locked.length} 项。`,
    );
  }

  private pickFromTheme(): void {
    const targets = listColorTargets(this.runtime.sections, this.runtime.store.values);
    const roles: Array<[keyof PaletteBase, ColorTarget["role"][]]> = [
      ["primary", ["primary", "accent", "other"]],
      ["accent", ["accent", "primary", "other"]],
      ["background", ["background"]],
      ["text", ["text", "muted"]],
    ];
    const base = { ...this.state.base[this.mode] };
    for (const [key, wanted] of roles) {
      const match = targets.find(
        (target) =>
          wanted.includes(target.role) &&
          (target.mode === null || target.mode === this.mode) &&
          !!target.current,
      );
      if (match?.current) base[key] = match.current;
    }
    this.state.base[this.mode] = normalizePaletteLabState({ base: { [this.mode]: base } }).base[this.mode];
  }

  private renderTargets(): void {
    if (!this.targetsEl) return;
    this.targetsEl.empty();
    const targets = listColorTargets(this.runtime.sections, this.runtime.store.values).filter(
      (target) => target.mode === null || target.mode === this.mode,
    );
    if (!targets.length) {
      this.targetsEl.createDiv({
        cls: "obplugin-palette-lab-empty",
        text: "当前主题没有声明可调颜色。",
      });
      return;
    }
    for (const target of targets) {
      const row = this.targetsEl.createDiv({ cls: "obplugin-palette-lab-color-row" });
      const swatch = row.createSpan({ cls: "obplugin-palette-lab-swatch" });
      swatch.style.backgroundColor = target.current ?? "transparent";
      row.createSpan({
        cls: "obplugin-palette-lab-color-name",
        text: `${target.title} · ${target.sectionId}`,
      });
      const locked = this.state.locked.includes(target.key);
      const button = row.createEl("button", {
        cls: "obplugin-palette-lab-lock",
        text: locked ? "锁定" : "自动",
      });
      button.addEventListener("click", () => {
        const index = this.state.locked.indexOf(target.key);
        if (index >= 0) this.state.locked.splice(index, 1);
        else this.state.locked.push(target.key);
        this.runtime.setLabState(this.state);
        button.setText(index >= 0 ? "自动" : "锁定");
        this.statusEl?.setText(
          `共识别 ${listColorTargets(this.runtime.sections, this.runtime.store.values).length} 个颜色项，已锁定 ${this.state.locked.length} 项。`,
        );
      });
    }
  }

  private renderPreview(): HTMLElement {
    const preview = this.contentEl.createDiv({ cls: "obplugin-palette-lab-preview" });
    preview.createDiv({ cls: "obplugin-palette-lab-preview-bar", text: "文件    配色笔记    工作计划" });
    const body = preview.createDiv({ cls: "obplugin-palette-lab-preview-body" });
    body.createDiv({ cls: "obplugin-palette-lab-preview-side", text: "灵感收集\n配色笔记\n学习笔记\n项目计划" });
    const main = body.createDiv({ cls: "obplugin-palette-lab-preview-main" });
    main.createEl("h1", { text: "把重要的内容留下来" });
    main.createEl("p", { text: "这是加粗文字，这是斜体文字，还有值得记住的高亮。" });
    main.createDiv({ cls: "obplugin-palette-lab-preview-callout", text: "每一种颜色，都让同一篇笔记有了不同的气质。" });
    main.createEl("h2", { text: "三级标题 · 今日灵感" });
    main.createEl("p", { text: "尝试将主色用于强调，辅助色用于装饰，让文字和背景保持清楚的层次。" });
    const list = main.createEl("ul");
    list.createEl("li", { text: "四级标题 · 小小的计划" });
    list.createEl("li", { text: "五级标题 · 一个细节" });
    list.createEl("li", { text: "六级标题 · 补充说明" });
    main.createEl("h3", { text: "任务与清单" });
    const tasks = main.createEl("ul", { cls: "obplugin-palette-lab-preview-tasks" });
    tasks.createEl("li", { text: "整理今天的笔记" });
    tasks.createEl("li", { text: "完成一个小目标" });
    tasks.createEl("li", { text: "给新的想法留一点空间" });
    return preview;
  }

  private updatePreview(): void {
    if (!this.previewEl) return;
    const base = this.state.base[this.mode];
    this.previewEl.style.setProperty("--obplugin-lab-primary", base.primary);
    this.previewEl.style.setProperty("--obplugin-lab-accent", base.accent);
    this.previewEl.style.setProperty("--obplugin-lab-background", base.background);
    this.previewEl.style.setProperty("--obplugin-lab-text", base.text);
  }

  private updateContrast(): void {
    if (!this.contrastEl) return;
    this.contrastEl.empty();
    for (const check of contrastReport(this.state.base[this.mode])) {
      const item = this.contrastEl.createSpan({
        cls: `obplugin-palette-lab-check ${check.pass ? "is-pass" : "is-fail"}`,
        text: `${check.label} ${check.ratio.toFixed(2)}:1`,
      });
      item.setAttribute("title", `最低建议 ${check.minimum}:1`);
    }
  }

  private scheduleApply(): void {
    window.clearTimeout(this.applyTimer);
    this.applyTimer = window.setTimeout(() => this.applyNow(), 250);
  }

  private applyNow(): void {
    window.clearTimeout(this.applyTimer);
    const generated = generatePaletteValues(
      this.runtime.sections,
      this.runtime.store.values,
      this.state,
      this.mode,
    );
    const next = { ...this.runtime.store.values, ...generated };
    this.runtime.store.replaceAll(next);
    this.runtime.rerenderPanels();
    this.statusEl?.setText(
      `已应用 ${Object.keys(generated).length} 项颜色，已锁定 ${this.state.locked.length} 项。`,
    );
    this.updateSwatches();
  }

  private updateSwatches(): void {
    if (!this.targetsEl) return;
    const rows = this.targetsEl.querySelectorAll<HTMLElement>(".obplugin-palette-lab-color-row");
    const targets = listColorTargets(this.runtime.sections, this.runtime.store.values).filter(
      (target) => target.mode === null || target.mode === this.mode,
    );
    rows.forEach((row, index) => {
      const swatch = row.querySelector<HTMLElement>(".obplugin-palette-lab-swatch");
      const target = targets[index];
      if (swatch && target) swatch.style.backgroundColor = target.current ?? "transparent";
    });
  }

  private resetGenerated(): void {
    const next = { ...this.runtime.store.values };
    const locked = new Set(this.state.locked);
    for (const target of listColorTargets(this.runtime.sections, next)) {
      if (!locked.has(target.key)) delete next[target.key];
    }
    this.runtime.store.replaceAll(next);
    this.runtime.rerenderPanels();
    this.renderTargets();
    this.statusEl?.setText("已把未锁定的颜色项恢复为自动。");
  }
}
