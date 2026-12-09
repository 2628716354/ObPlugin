/**
 * 配色实验室弹窗：左侧控制栏 + 右侧仿真 Obsidian 笔记预览。
 *
 * 布局参考 Phycat 的配色生成器，但数据来源是本插件已解析出的 @settings 颜色项，
 * 不绑定任何具体主题的变量表。基础色改动 250ms 去抖后一次性写回 store。
 */
import chroma from "chroma-js";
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

const FILE_TREE: Array<[string, string[]]> = [
  ["灵感收集", ["配色笔记", "学习笔记", "项目计划"]],
  ["学习日记", ["配色笔记"]],
  ["项目计划", ["配色笔记"]],
  ["生活记录", []],
  ["阅读摘录", ["配色笔记"]],
  ["随手记", ["配色笔记"]],
  ["抽屉", ["配色笔记"]],
];

/** 根据颜色本身挑一个可读的前景色，避免亮色主色上写白字看不清。 */
function readableOn(color: string): string {
  return chroma.contrast(color, "#ffffff") >= chroma.contrast(color, "#000000")
    ? "#ffffff"
    : "#000000";
}

export class PaletteLabModal extends Modal {
  private mode: PaletteMode;
  private state;
  private applyTimer = 0;
  private previewEl: HTMLElement | null = null;
  private contrastEl: HTMLElement | null = null;
  private targetsEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private sideEl: HTMLElement | null = null;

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
    this.sideEl = null;
  }

  private render(): void {
    const scrollTop = this.sideEl?.scrollTop ?? 0;
    this.contentEl.empty();

    const layout = this.contentEl.createDiv({ cls: "obplugin-palette-lab-layout" });
    this.sideEl = layout.createDiv({ cls: "obplugin-palette-lab-side" });

    this.renderThemeHeader(this.sideEl);
    this.renderModeSwitch(this.sideEl);
    this.renderBaseControls(this.sideEl);
    this.renderGenerateButtons(this.sideEl);
    this.renderAdvanced(this.sideEl);
    this.renderQuality(this.sideEl);
    this.renderFooter(this.sideEl);

    const stage = layout.createDiv({ cls: "obplugin-palette-lab-stage" });
    this.renderStageToolbar(stage);
    this.previewEl = this.renderPreview(stage);

    this.updatePreview();
    this.updateContrast();
    this.sideEl.scrollTop = scrollTop;
  }

  /** 左侧顶部：当前主题 + 取色入口 */
  private renderThemeHeader(parent: HTMLElement): void {
    const box = parent.createDiv({ cls: "obplugin-palette-lab-theme" });
    box.createSpan({ cls: "obplugin-palette-lab-theme-caption", text: "主题预览" });
    const row = box.createDiv({ cls: "obplugin-palette-lab-theme-row" });
    row.createSpan({ cls: "obplugin-palette-lab-theme-name", text: this.themeName() });
    new ButtonComponent(row)
      .setButtonText("从当前主题取色")
      .setTooltip("用当前主题里已声明的颜色填充基础色")
      .onClick(() => {
        this.pickFromTheme();
        this.runtime.setLabState(this.state);
        this.render();
        this.applyNow();
      });
  }

  private themeName(): string {
    const match = Array.from(document.body.classList)
      .find((name) => name.startsWith("theme-") && name !== "theme-dark" && name !== "theme-light");
    return match ? match.slice(6) : "当前主题";
  }

  private renderModeSwitch(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: "obplugin-palette-lab-modes" });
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

  private renderBaseControls(parent: HTMLElement): void {
    parent.createDiv({
      cls: "obplugin-palette-lab-section-title",
      text: `基础色 · ${this.mode === "light" ? "亮色" : "暗色"}（其余颜色自动推导）`,
    });
    const grid = parent.createDiv({ cls: "obplugin-palette-lab-base" });
    for (const [key, title] of BASE_LABELS) {
      const item = grid.createDiv({ cls: "obplugin-palette-lab-base-item" });
      const color = this.state.base[this.mode][key];
      const swatch = item.createDiv({ cls: "obplugin-palette-lab-base-swatch" });
      swatch.style.backgroundColor = color;
      item.createSpan({ cls: "obplugin-palette-lab-base-name", text: title });

      const input = swatch.createEl("input", {
        cls: "obplugin-palette-lab-color-input",
        attr: { type: "color", "aria-label": title },
      }) as HTMLInputElement;
      input.value = color;
      input.addEventListener("input", () => {
        this.state.base[this.mode][key] = input.value;
        swatch.style.backgroundColor = input.value;
        hex.setText(input.value);
        this.runtime.setLabState(this.state);
        this.updatePreview();
        this.updateContrast();
        this.scheduleApply();
      });

      const hex = item.createSpan({
        cls: "obplugin-palette-lab-base-hex",
        text: color,
      });
    }
  }

  private renderGenerateButtons(parent: HTMLElement): void {
    const actions = parent.createDiv({ cls: "obplugin-palette-lab-actions" });
    new ButtonComponent(actions)
      .setButtonText(`生成对应的${this.mode === "light" ? "暗色" : "亮色"}`)
      .setTooltip("按当前基础色推导另一套配色，并切换过去")
      .onClick(() => {
        const other: PaletteMode = this.mode === "light" ? "dark" : "light";
        this.state.base[other] = deriveCounterpart(this.state.base[this.mode], this.mode, other);
        this.runtime.setLabState(this.state);
        this.mode = other;
        this.render();
        this.applyNow();
      });
  }

  /** 高级颜色：可折叠的颜色项清单，逐项决定自动跟随还是手动锁定。 */
  private renderAdvanced(parent: HTMLElement): void {
    const details = parent.createEl("details", { cls: "obplugin-palette-lab-advanced" });
    const summary = details.createEl("summary", { cls: "obplugin-palette-lab-advanced-head" });
    summary.createSpan({ text: "高级颜色" });
    summary.createSpan({
      cls: "obplugin-palette-lab-advanced-count",
      text: `${listColorTargets(this.runtime.sections, this.runtime.store.values).length} 项`,
    });

    const body = details.createDiv({ cls: "obplugin-palette-lab-advanced-body" });
    body.createDiv({
      cls: "obplugin-palette-lab-hint",
      text: "点击「自动 / 锁定」决定是否跟随基础色；锁定的项不会被重新生成。",
    });
    this.targetsEl = body.createDiv({ cls: "obplugin-palette-lab-targets" });
    this.renderTargets();

    const reset = new ButtonComponent(body)
      .setButtonText("全部恢复自动")
      .onClick(() => this.resetGenerated());
    reset.buttonEl.addClass("obplugin-palette-lab-reset");
  }

  private renderQuality(parent: HTMLElement): void {
    parent.createDiv({
      cls: "obplugin-palette-lab-section-title",
      text: "质量与交互",
    });
    this.contrastEl = parent.createDiv({ cls: "obplugin-palette-lab-contrast" });
  }

  private renderFooter(parent: HTMLElement): void {
    const footer = parent.createDiv({ cls: "obplugin-palette-lab-footer" });
    const apply = new ButtonComponent(footer)
      .setButtonText("生成并应用")
      .setCta()
      .onClick(() => this.applyNow());
    apply.buttonEl.addClass("obplugin-palette-lab-apply");

    new ButtonComponent(footer)
      .setButtonText("导出 JSON")
      .onClick(() => {
        new StyleSettingsExportModal(this.app, "配色实验室", { ...this.runtime.store.values }).open();
      });

    this.statusEl = footer.createDiv({ cls: "obplugin-palette-lab-status" });
    this.updateStatus(
      `共识别 ${listColorTargets(this.runtime.sections, this.runtime.store.values).length} 个颜色项，已锁定 ${this.state.locked.length} 项。`,
    );
  }

  private updateStatus(text: string): void {
    this.statusEl?.setText(text);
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
        button.toggleClass("is-locked", index < 0);
        this.updateStatus(
          `共识别 ${listColorTargets(this.runtime.sections, this.runtime.store.values).length} 个颜色项，已锁定 ${this.state.locked.length} 项。`,
        );
      });
      button.toggleClass("is-locked", locked);
    }
  }

  /** 右侧舞台顶部的仿真工具栏，只做视觉参照，不接实际 Obsidian 设置。 */
  private renderStageToolbar(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: "obplugin-palette-lab-stage-bar" });
    bar.createSpan({ cls: "obplugin-palette-lab-stage-title", text: this.themeName() });
    const tools = bar.createDiv({ cls: "obplugin-palette-lab-stage-tools" });
    for (const text of ["布局", "甲/中", "双月子", "双栏", "跳转控件"]) {
      tools.createSpan({ text });
    }
  }

  private renderPreview(parent: HTMLElement): HTMLElement {
    const preview = parent.createDiv({ cls: "obplugin-palette-lab-preview" });
    const shell = preview.createDiv({ cls: "obplugin-palette-lab-preview-shell" });

    const files = shell.createDiv({ cls: "obplugin-palette-lab-preview-files" });
    files.createDiv({ cls: "obplugin-palette-lab-preview-files-title", text: "文件" });
    let activeUsed = false;
    for (const [folder, children] of FILE_TREE) {
      const group = files.createDiv({ cls: "obplugin-palette-lab-file-group" });
      group.createSpan({ cls: "obplugin-palette-lab-file-arrow", text: "⌄" });
      group.createSpan({ cls: "obplugin-palette-lab-file-icon", text: "▦" });
      group.createSpan({ text: folder });
      for (const child of children) {
        const active = child === "配色笔记" && !activeUsed;
        if (active) activeUsed = true;
        const item = files.createDiv({
          cls: `obplugin-palette-lab-file-item${active ? " is-active" : ""}`,
        });
        item.createSpan({ cls: "obplugin-palette-lab-file-icon", text: "◈" });
        item.createSpan({ text: child });
      }
    }

    const editor = shell.createDiv({ cls: "obplugin-palette-lab-preview-editor" });
    const tabs = editor.createDiv({ cls: "obplugin-palette-lab-preview-tabs" });
    for (const text of ["灵感", "配色笔记", "工作计划"]) {
      tabs.createSpan({
        cls: `obplugin-palette-lab-preview-tab${text === "配色笔记" ? " is-active" : ""}`,
        text,
      });
    }

    const doc = editor.createDiv({ cls: "obplugin-palette-lab-preview-doc" });
    doc.createDiv({
      cls: "obplugin-palette-lab-doc-crumb",
      text: "文件  /  灵感收集  /  配色笔记",
    });
    doc.createEl("h1", { text: "把重要的内容留下来" });
    const lead = doc.createEl("p");
    lead.createSpan({ text: "这是" });
    lead.createEl("strong", { text: "加粗文字" });
    lead.createSpan({ text: "，这是" });
    lead.createEl("em", { text: "斜体文字" });
    lead.createSpan({ text: "，还有值得记住的" });
    lead.createEl("mark", { text: "高亮" });
    lead.createSpan({ text: "。" });

    const callout = doc.createDiv({ cls: "obplugin-palette-lab-preview-callout" });
    callout.createSpan({ cls: "obplugin-palette-lab-callout-icon", text: "✦" });
    callout.createSpan({ text: "每一种颜色，都让同一篇笔记有了不同的气质。" });

    doc.createEl("h2", { text: "三级标题 · 今日灵感" });
    doc.createEl("p", {
      text: "尝试将主色用于强调，辅助色用于装饰，让文字和背景保持清楚的层次。",
    });

    const outline = doc.createEl("ul", { cls: "obplugin-palette-lab-preview-outline" });
    outline.createEl("li", { text: "四级标题 · 小小的计划" });
    outline.createEl("li", { text: "五级标题 · 一个细节" });
    outline.createEl("li", { text: "六级标题 · 补充说明" });

    doc.createEl("h3", { text: "任务与清单" });
    const tasks = doc.createEl("ul", { cls: "obplugin-palette-lab-preview-tasks" });
    for (const text of ["整理今天的笔记", "完成一个小目标", "给新的想法留一点空间"]) {
      const task = tasks.createEl("li");
      task.createSpan({ cls: "obplugin-palette-lab-task-check", text: "○" });
      task.createSpan({ text });
    }

    const numbered = doc.createEl("ol", { cls: "obplugin-palette-lab-preview-numbered" });
    numbered.createEl("li", { text: "记录一个想法" });
    numbered.createEl("li", { text: "连接已有的知识" });

    const code = doc.createDiv({ cls: "obplugin-palette-lab-preview-code" });
    code.createDiv({ cls: "obplugin-palette-lab-code-lang", text: "css" });
    code.createDiv({
      text: "--accent: var(--obplugin-lab-primary);\n--background: var(--obplugin-lab-background);",
    });

    return preview;
  }

  /** 把四种基础色派生为预览区用的整套语义色，纯展示，不改主题变量。 */
  private updatePreview(): void {
    if (!this.previewEl) return;
    const base = this.state.base[this.mode];
    const primary = chroma(base.primary);
    const accent = chroma(base.accent);
    const background = chroma(base.background);
    const text = chroma(base.text);
    const mix = (from: chroma.Color, to: chroma.Color, amount: number): string =>
      chroma.mix(from, to, amount, "rgb").css();

    const vars: Record<string, string> = {
      "--obplugin-lab-primary": base.primary,
      "--obplugin-lab-accent": base.accent,
      "--obplugin-lab-background": base.background,
      "--obplugin-lab-text": base.text,
      "--obplugin-lab-on-primary": readableOn(base.primary),
      "--obplugin-lab-muted": mix(text, background, 0.32),
      "--obplugin-lab-faint": mix(text, background, 0.55),
      "--obplugin-lab-border": mix(text, background, 0.86),
      "--obplugin-lab-surface": mix(background, text, 0.04),
      "--obplugin-lab-surface-alt": mix(background, text, 0.08),
      "--obplugin-lab-sidebar": mix(background, primary, 0.1),
      "--obplugin-lab-sidebar-hover": mix(background, primary, 0.18),
      "--obplugin-lab-callout": mix(accent, background, 0.12),
      "--obplugin-lab-highlight": mix(accent, background, 0.45),
    };
    for (const [name, value] of Object.entries(vars)) {
      this.previewEl.style.setProperty(name, value);
    }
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
    this.updateStatus(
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
    this.updateStatus("已把未锁定的颜色项恢复为自动。");
  }
}
