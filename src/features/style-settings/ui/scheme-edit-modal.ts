/**
 * 编辑一份已保存的整体配色方案。
 *
 * 方案本质就是一份 `sectionId@@settingId` → 值的 JSON 快照，所以这里直接开放 JSON
 * 编辑：粘别人的配置、批量改色、删掉不想要的键都可以。保存时统一校验，坏 JSON 绝不
 * 落到磁盘覆盖原本能用的方案。
 */
import { App } from "obsidian";
import { parseSchemeValues, type StyleScheme } from "../core/schemes";
import type { SettingValues } from "../core/types";
import { addPasteButton } from "../../../core/ui/clipboard";
import { errorMessage } from "../../../core/errors";

import { ButtonComponent, TextAreaComponent } from "../../../core/ui/form";
import { Modal } from "../../../core/ui/modal";
import { Notice } from "../../../core/ui/notice";
export interface SchemeEditHost {
  updateScheme(id: string, name: string, values: SettingValues): Promise<StyleScheme | null>;
  applyScheme(id: string): void;
}

export class SchemeEditModal extends Modal {
  constructor(
    app: App,
    private readonly scheme: StyleScheme,
    private readonly host: SchemeEditHost,
    /** 编辑前是否正在使用这套方案：是的话保存后要重新应用，否则改动看不到 */
    private readonly wasActive: boolean,
    private readonly onSaved?: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("modal-style-settings");
    this.modalEl.addClass("obplugin-scheme-edit-modal");
    this.titleEl.setText(`编辑配色方案 · ${this.scheme.name}`);

    const nameRow = this.contentEl.createDiv({ cls: "obplugin-scheme-edit-name" });
    nameRow.createSpan({ text: "名称" });
    const nameInput = nameRow.createEl("input", {
      type: "text",
      attr: { spellcheck: "false" },
    });
    nameInput.value = this.scheme.name;

    // 说明与「粘贴」图标同一行：AI 生成的 JSON 常常是整段覆盖，
    // 没必要让用户手动全选删掉旧内容再按 Ctrl+V
    const hintRow = this.contentEl.createDiv({ cls: "obplugin-scheme-edit-hint-row" });
    hintRow.createDiv({
      cls: "obplugin-scheme-edit-hint",
      text: "方案就是一份设置快照，可直接改 JSON；键为「分类@@设置名」，值只支持字符串 / 数字 / 布尔。",
    });
    const error = this.contentEl.createDiv({ cls: "style-settings-import-error" });
    const json = new TextAreaComponent(this.contentEl).setValue(
      JSON.stringify(this.scheme.values, null, 2),
    );
    json.inputEl.addClass("obplugin-scheme-edit-json");

    addPasteButton(hintRow, json.inputEl, {
      tip: "粘贴剪贴板里的 JSON（整段替换当前内容）",
      onPasted: () => error.removeClass("active"),
    });

    const actions = this.contentEl.createDiv({ cls: "obplugin-scheme-edit-actions" });
    new ButtonComponent(actions).setButtonText("取消").onClick(() => this.close());
    const save = new ButtonComponent(actions).setButtonText("保存修改").setCta();
    save.onClick(() => {
      void (async () => {
        let values: SettingValues;
        try {
          values = parseSchemeValues(json.inputEl.value);
        } catch (cause) {
          error.addClass("active");
          error.setText(errorMessage(cause));
          return;
        }
        error.removeClass("active");
        const updated = await this.host.updateScheme(this.scheme.id, nameInput.value, values);
        if (!updated) {
          error.addClass("active");
          error.setText("保存失败：方案已经不存在");
          return;
        }
        // 正在使用的方案改完要重新套用；否则「保存成功但界面没变」
        if (this.wasActive) this.host.applyScheme(updated.id);
        new Notice(`配色方案「${updated.name}」已更新`, 3000);
        this.onSaved?.();
        this.close();
      })();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
