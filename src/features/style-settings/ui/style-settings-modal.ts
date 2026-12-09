/**
 * 样式设置面板：按 CSS 里的 @settings 定义动态渲染控件。
 *
 * 原生 DOM 实现，与插件现有的二级弹窗一致；保存走 controller → plugin.settings，
 * 修改后立即重新应用样式，不需要重载插件。
 */
import chroma from "chroma-js";
import { Component, MarkdownRenderer, Modal, Notice, type App } from "obsidian";
import type { StyleSettingsController } from "../controller";
import { exportStyleCss, exportValuesJson, parseValuesJson } from "../logic/exchange";
import { localizedText } from "../logic/parse";
import type {
  ParsedStyleSettings,
  StyleSettingDef,
} from "../logic/types";
import { settingKey, valueFor, type ThemeVariant } from "../logic/values";

function textOf(value: string | number | boolean): string {
  return String(value);
}

/** 颜色输入框需要一个合法 hex；非 hex 配置值用 chroma 转换，失败退回黑色 */
function colorInputValue(value: string | number | boolean): string {
  try {
    return chroma(String(value)).hex();
  } catch {
    return "#000000";
  }
}

export class StyleSettingsModal extends Modal {
  private query = "";
  /** MarkdownRenderer 需要一个 Component 管理生命周期，Modal 本身不是 Component */
  private readonly markdownComponent = new Component();

  constructor(
    app: App,
    private readonly controller: StyleSettingsController,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("样式设置");
    this.modalEl.addClass("obplugin-ss-modal");
    this.markdownComponent.load();
    this.render();
  }

  onClose(): void {
    this.markdownComponent.unload();
    super.onClose();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.createDiv({
      cls: "obplugin-ss-hint",
      text: "读取主题、CSS 片段与插件样式里的 @settings 定义。修改后立即生效，值保存在本插件设置中。",
    });

    if (this.controller.warnings.length > 0) {
      const box = root.createDiv({ cls: "obplugin-ss-warnings" });
      box.createDiv({ cls: "obplugin-ss-warnings-title", text: `解析警告（${this.controller.warnings.length}）` });
      for (const warning of this.controller.warnings.slice(0, 30)) {
        box.createDiv({ text: `[${warning.source}] ${warning.message}` });
      }
    }

    const search = root.createEl("input", {
      cls: "obplugin-ss-search",
      type: "text",
      placeholder: "搜索设置…",
    });
    search.value = this.query;
    search.addEventListener("input", () => {
      this.query = search.value.trim().toLowerCase();
      for (const section of Array.from(root.querySelectorAll<HTMLElement>(".obplugin-ss-section"))) {
        this.updateVisibility(section);
      }
    });

    if (this.controller.configs.length === 0) {
      root.createDiv({
        cls: "obplugin-ss-empty",
        text: "没有发现 @settings 配置。启用带 Style Settings 配置的主题或 CSS 片段后再打开本面板。",
      });
    }

    for (const config of this.controller.configs) {
      this.renderConfig(root, config);
    }

    const footer = root.createDiv({ cls: "obplugin-ss-footer" });
    const buttons = footer.createDiv({ cls: "obplugin-ss-actions" });
    this.actionButton(buttons, "导出 JSON", () => this.download("style-settings.json", exportValuesJson(this.controller.values)));
    this.actionButton(buttons, "导入 JSON", () => {
      new StyleSettingsImportModal(this.app, this.controller).open();
    });
    this.actionButton(buttons, "导出 CSS", () =>
      this.download("style-settings.css", exportStyleCss(this.controller.configs, this.controller.values)),
    );
    this.actionButton(buttons, "重置全部", () => {
      if (!window.confirm("确定清除所有样式设置的自定义值，恢复片段默认值？")) return;
      void this.controller.resetAll().then(() => {
        new Notice("已恢复默认样式");
        this.render();
      });
    });
  }

  private renderConfig(root: HTMLElement, config: ParsedStyleSettings): void {
    const section = root.createEl("details", { cls: "obplugin-ss-section" });
    section.open = true;
    const summary = section.createEl("summary", { cls: "obplugin-ss-section-title" });
    summary.createSpan({ text: config.name });
    summary.createSpan({
      cls: "obplugin-ss-section-meta",
      text: `${config.settings.length} 项 · ${config.source}`,
    });

    const body = section.createDiv({ cls: "obplugin-ss-section-body" });
    for (const def of config.settings) {
      const title = localizedText(def.titles, def.title, this.controller.language());
      const description = localizedText(def.descriptions, def.description, this.controller.language());
      if (def.type === "heading") {
        this.renderHeading(body, def, title);
      } else if (def.type === "info-text") {
        this.renderInfo(body, def, description);
      } else {
        this.renderControl(body, config, def, title, description);
      }
    }
    this.updateVisibility(section);
  }

  /** 标题行可折叠其后的控件，直到下一个标题 */
  private renderHeading(parent: HTMLElement, def: StyleSettingDef, title: string): void {
    const row = parent.createDiv({ cls: `obplugin-ss-heading obplugin-ss-heading-${def.level}` });
    row.dataset.role = "heading";
    row.dataset.collapsed = def.collapsed ? "1" : "0";
    const button = row.createEl("button", { cls: "obplugin-ss-heading-btn", type: "button" });
    button.setText(`${def.collapsed ? "▸" : "▾"} ${title}`);
    button.addEventListener("click", () => {
      const collapsed = row.dataset.collapsed === "1";
      row.dataset.collapsed = collapsed ? "0" : "1";
      button.setText(`${collapsed ? "▾" : "▸"} ${title}`);
      const section = row.closest(".obplugin-ss-section");
      if (section instanceof HTMLElement) this.updateVisibility(section);
    });
  }

  private renderInfo(parent: HTMLElement, def: StyleSettingDef, description: string): void {
    const row = parent.createDiv({ cls: "obplugin-ss-row obplugin-ss-row--info" });
    row.dataset.role = "control";
    row.dataset.search = `${def.title} ${def.description}`.toLowerCase();
    if (def.markdown && description) {
      const content = row.createDiv({ cls: "obplugin-ss-info-markdown markdown-rendered" });
      void MarkdownRenderer.render(this.app, description, content, "", this.markdownComponent);
    } else {
      row.createDiv({ cls: "obplugin-ss-info", text: description || def.title });
    }
  }

  private renderControl(
    parent: HTMLElement,
    config: ParsedStyleSettings,
    def: StyleSettingDef,
    title: string,
    description: string,
  ): void {
    const row = parent.createDiv({ cls: "obplugin-ss-row" });
    row.dataset.role = "control";
    row.dataset.search = `${def.title} ${def.description} ${config.name}`.toLowerCase();
    const info = row.createDiv({ cls: "obplugin-ss-row-info" });
    info.createDiv({ cls: "obplugin-ss-row-title", text: title });
    if (description) info.createDiv({ cls: "obplugin-ss-row-desc", text: description });

    const control = row.createDiv({ cls: "obplugin-ss-row-control" });
    const key = settingKey(config.id, def.id);
    const current = valueFor(this.controller.values, def, config.id);

    switch (def.type) {
      case "class-toggle": {
        const label = control.createEl("label", { cls: "obplugin-ss-toggle" });
        const input = label.createEl("input", { type: "checkbox" });
        input.checked = current === true;
        label.createSpan({ cls: "obplugin-ss-toggle-label", text: current === true ? "开" : "关" });
        input.addEventListener("change", () => {
          label.querySelector(".obplugin-ss-toggle-label")?.setText(input.checked ? "开" : "关");
          void this.controller.setValue(key, input.checked);
        });
        break;
      }

      case "class-select":
      case "variable-select": {
        const select = control.createEl("select", { cls: "obplugin-ss-select" });
        if (def.allowEmpty) {
          const empty = select.createEl("option", { value: "", text: "无" });
          empty.selected = !textOf(current);
        }
        for (const option of def.options) {
          const el = select.createEl("option", { value: option.value, text: option.label });
          el.selected = textOf(current) === option.value;
        }
        select.addEventListener("change", () => void this.controller.setValue(key, select.value));
        break;
      }

      case "variable-text": {
        const input = control.createEl("input", {
          cls: "obplugin-ss-input",
          type: "text",
          value: textOf(current),
        });
        input.addEventListener("change", () => void this.controller.setValue(key, input.value));
        break;
      }

      case "variable-number": {
        const input = control.createEl("input", {
          cls: "obplugin-ss-input obplugin-ss-input--number",
          type: "number",
          value: textOf(current),
        });
        if (def.format) control.createSpan({ cls: "obplugin-ss-unit", text: def.format });
        input.addEventListener("change", () => {
          const value = Number(input.value);
          if (Number.isFinite(value)) void this.controller.setValue(key, value);
        });
        break;
      }

      case "variable-number-slider": {
        const range = control.createEl("input", {
          cls: "obplugin-ss-slider",
          type: "range",
        });
        range.min = String(def.min);
        range.max = String(def.max);
        range.step = String(def.step > 0 ? def.step : 1);
        range.value = String(Number(current) || def.min);
        const readout = control.createSpan({ cls: "obplugin-ss-readout", text: `${range.value}${def.format}` });
        range.addEventListener("input", () => {
          readout.setText(`${range.value}${def.format}`);
          void this.controller.setValue(key, Number(range.value));
        });
        break;
      }

      case "variable-color": {
        this.renderColorPicker(control, key, current, def.opacity);
        break;
      }

      case "variable-themed-color": {
        const wrap = control.createDiv({ cls: "obplugin-ss-themed" });
        for (const theme of ["light", "dark"] as ThemeVariant[]) {
          const item = wrap.createDiv({ cls: "obplugin-ss-themed-item" });
          item.createSpan({ cls: "obplugin-ss-theme-label", text: theme === "light" ? "亮色" : "暗色" });
          this.renderColorPicker(
            item,
            settingKey(config.id, def.id, theme),
            valueFor(this.controller.values, def, config.id, theme),
            def.opacity,
          );
        }
        break;
      }

      case "color-gradient":
        control.createDiv({
          cls: "obplugin-ss-readonly",
          text: `自动生成（${def.from} → ${def.to}，步长 ${def.gradientStep}）`,
        });
        break;
    }
  }

  private renderColorPicker(
    parent: HTMLElement,
    key: string,
    current: string | number | boolean,
    opacity: boolean,
  ): void {
    const picker = parent.createEl("input", { cls: "obplugin-ss-color", type: "color" });
    picker.value = colorInputValue(current);
    const text = parent.createEl("input", {
      cls: "obplugin-ss-input obplugin-ss-color-text",
      type: "text",
      value: textOf(current),
    });
    picker.addEventListener("input", () => {
      text.value = picker.value;
      void this.controller.setValue(key, picker.value);
    });
    text.addEventListener("change", () => {
      const raw = text.value.trim();
      try {
        picker.value = chroma(raw).hex();
        void this.controller.setValue(key, raw);
      } catch {
        new Notice(`无法识别的颜色：${raw}`, 4000);
        text.value = picker.value;
      }
    });
    if (opacity) parent.createSpan({ cls: "obplugin-ss-unit", text: "含透明度" });
  }

  /** 搜索 + 折叠同时生效；标题在没有可见子控件时自动隐藏 */
  private updateVisibility(section: HTMLElement): void {
    let collapsed = false;
    let heading: HTMLElement | null = null;
    let headingVisible = false;
    for (const node of Array.from(section.querySelectorAll<HTMLElement>("[data-role]"))) {
      if (node.dataset.role === "heading") {
        if (heading) heading.style.display = headingVisible ? "" : "none";
        heading = node;
        collapsed = node.dataset.collapsed === "1";
        headingVisible = false;
        node.style.display = "";
        continue;
      }
      const matches = !this.query || (node.dataset.search ?? "").includes(this.query);
      const visible = matches && !collapsed;
      node.style.display = visible ? "" : "none";
      if (visible) headingVisible = true;
    }
    if (heading) heading.style.display = headingVisible ? "" : "none";
  }

  private actionButton(parent: HTMLElement, label: string, onClick: () => void): void {
    const button = parent.createEl("button", { cls: "obplugin-ss-btn", type: "button", text: label });
    button.addEventListener("click", onClick);
  }

  private download(name: string, content: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    new Notice(`已导出 ${name}`);
  }
}

/** 导入弹窗：粘贴 JSON 后合并到当前值 */
class StyleSettingsImportModal extends Modal {
  constructor(
    app: App,
    private readonly controller: StyleSettingsController,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("导入样式设置");
    this.contentEl.createDiv({
      cls: "obplugin-ss-hint",
      text: "粘贴此前导出的 JSON。只导入当前 CSS 里仍然存在的配置键，其余忽略。",
    });
    const input = this.contentEl.createEl("textarea", { cls: "obplugin-ss-import" });
    input.rows = 12;
    input.placeholder = '{ "version": 1, "values": { ... } }';
    const button = this.contentEl.createEl("button", {
      cls: "obplugin-ss-btn",
      type: "button",
      text: "导入",
    });
    button.addEventListener("click", () => {
      const values = parseValuesJson(input.value);
      if (!values) {
        new Notice("JSON 格式不正确");
        return;
      }
      void this.controller.importValues(values).then(() => {
        new Notice("导入完成");
        this.close();
      });
    });
  }
}
