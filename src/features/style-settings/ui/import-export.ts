/** 样式设置的导入 / 导出弹窗（自研实现）。 */
import { App, ButtonComponent, Modal, Setting, TextAreaComponent } from "obsidian";
import type { SettingValue, SettingValues } from "../core/types";
import { label } from "../core/locale";

export class StyleSettingsExportModal extends Modal {
  constructor(
    app: App,
    private readonly section: string,
    private readonly config: SettingValues,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("modal-style-settings");
    this.titleEl.setText(`${label("Export")} · ${this.section}`);
    new Setting(this.contentEl).setName(`${label("Export")}：${this.section}`);

    const output = JSON.stringify(this.config, null, 2);
    new TextAreaComponent(this.contentEl).setValue(output).setDisabled(true);

    const actions = this.contentEl.createDiv({ cls: "obplugin-style-settings-actions" });
    new ButtonComponent(actions)
      .setButtonText(label("Copy to clipboard"))
      .onClick(async () => {
        await navigator.clipboard.writeText(output);
      });
    const link = actions.createEl("a", {
      cls: "style-settings-download",
      text: label("Download"),
      attr: {
        download: "style-settings.json",
        href: `data:application/json;charset=utf-8,${encodeURIComponent(output)}`,
      },
    });
    link.setAttribute("role", "button");
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class StyleSettingsImportModal extends Modal {
  constructor(
    app: App,
    private readonly onImport: (values: SettingValues) => Promise<void> | void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("modal-style-settings");
    this.titleEl.setText(label("Import style setting"));
    new Setting(this.contentEl)
      .setName(label("Import style setting"))
      .setDesc("导入完整或部分配置；同名项会覆盖当前设置。");

    const error = this.contentEl.createDiv({ cls: "style-settings-import-error" });
    const textarea = new TextAreaComponent(this.contentEl).setPlaceholder(
      label("Paste config here"),
    );

    const apply = async (raw: string): Promise<void> => {
      try {
        if (!raw.trim()) throw new Error("config is empty");
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const values: SettingValues = {};
        for (const [key, value] of Object.entries(parsed)) {
          if (
            typeof value === "string" ||
            typeof value === "boolean" ||
            (typeof value === "number" && Number.isFinite(value))
          ) {
            values[key] = value as SettingValue;
          }
        }
        await this.onImport(values);
        this.close();
      } catch (cause) {
        error.addClass("active");
        error.setText(`${label("Error:")} ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    };

    const actions = this.contentEl.createDiv({ cls: "obplugin-style-settings-actions" });
    new ButtonComponent(actions).setButtonText(label("Save")).onClick(() => {
      void apply(textarea.inputEl.value);
    });

    const file = actions.createEl("input", {
      cls: "style-settings-import-input",
      attr: { type: "file", accept: ".json" },
    });
    file.addEventListener("change", () => {
      const picked = file.files?.[0];
      if (!picked) return;
      void picked.text().then((text) => apply(text));
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
