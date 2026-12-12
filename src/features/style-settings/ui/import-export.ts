/** 样式设置的导入 / 导出弹窗（自研实现）。 */
import { App, ButtonComponent, Modal, Notice, Setting, TextAreaComponent, setIcon } from "obsidian";
import type { SettingValue, SettingValues } from "../core/types";
import { label } from "../core/locale";
import { attachTooltip } from "../../../core/ui/tooltip";
import { addPasteButton } from "../../../core/ui/clipboard";
import { errorMessage } from "../../../core/errors";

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

    const output = JSON.stringify(this.config, null, 2);
    // 标题已经写了「导出 · 分类」，这里不再重复一行文字；只留右上角两个图标。
    const header = this.contentEl.createDiv({ cls: "obplugin-export-header" });
    // 可编辑：粘贴进来改几个键再导出 / 复制很常用，旧版 setDisabled(true) 挡住了
    const area = new TextAreaComponent(this.contentEl).setValue(output);

    // 复制 / 下载做成标题行右上角两个图标；操作的是输入框当前内容（可能已被改过）
    const actions = header.createDiv({ cls: "obplugin-export-actions" });

    const copy = actions.createEl("button", {
      cls: "clickable-icon",
      attr: { type: "button" },
    });
    setIcon(copy, "copy");
    attachTooltip(copy, label("Copy to clipboard"));
    copy.addEventListener("click", () => {
      void navigator.clipboard
        .writeText(area.inputEl.value)
        .then(() => new Notice("已复制到剪贴板", 2000))
        .catch(() => new Notice("复制失败，请手动选择文本复制", 3000));
    });

    const download = actions.createEl("button", {
      cls: "clickable-icon",
      attr: { type: "button" },
    });
    setIcon(download, "download");
    attachTooltip(download, label("Download"));
    download.addEventListener("click", () => {
      const url = URL.createObjectURL(
        new Blob([area.inputEl.value], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "style-settings.json";
      link.click();
      // 立刻 revoke 会让部分浏览器拿不到 Blob，留一小段时间再回收
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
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
    const head = new Setting(this.contentEl)
      .setName(label("Import style setting"))
      .setDesc("导入完整或部分配置；同名项会覆盖当前设置。");

    const error = this.contentEl.createDiv({ cls: "style-settings-import-error" });
    const textarea = new TextAreaComponent(this.contentEl).setPlaceholder(
      label("Paste config here"),
    );
    addPasteButton(head.controlEl, textarea.inputEl, {
      tip: "粘贴剪贴板里的配置 JSON（整段替换）",
      onPasted: () => error.removeClass("active"),
    });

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
        error.setText(`${label("Error:")} ${errorMessage(cause)}`);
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
