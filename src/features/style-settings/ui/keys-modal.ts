/**
 * 「当前主题的 Key 清单」弹窗：整段复制给外部 AI，让它按真实存在的 key 生成配色 JSON。
 *
 * 为什么不放进导出弹窗：导出的是一份已有配置的 JSON，而这里输出的是**当前主题
 * 解析出来的可配置项清单**（含类型、可选值、当前值）+ 给 AI 的指令，用途完全不同。
 */
import { App, Modal, Notice, TextAreaComponent, setIcon } from "obsidian";
import { attachTooltip } from "../../../core/ui/tooltip";
import { buildThemeKeysText } from "../core/keys";
import type { SettingValues, StyleSection } from "../core/types";
import { SchemeJsonModal, type SchemeJsonHost } from "./scheme-json-modal";

export class ThemeKeysModal extends Modal {
  constructor(
    app: App,
    private readonly sections: readonly StyleSection[],
    private readonly values: SettingValues,
    private readonly host: SchemeJsonHost,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("modal-style-settings");
    this.modalEl.addClass("obplugin-keys-modal");
    this.titleEl.setText("当前主题的 Key 清单");

    const summary = buildThemeKeysText(this.sections, this.values);

    const header = this.contentEl.createDiv({ cls: "obplugin-export-header" });
    header.createDiv({
      cls: "obplugin-keys-hint",
      text: `共 ${summary.count} 个键 / ${summary.sectionCount} 个分类，整段复制给 AI 即可按真实 key 生成配色 JSON。`,
    });
    const actions = header.createDiv({ cls: "obplugin-export-actions" });

    // 和导出弹窗一致：可编辑（用户可以自己删掉不想给的分类，或补两句要求）
    const area = new TextAreaComponent(this.contentEl)
      .setValue(summary.text)
      .setPlaceholder("当前主题没有可配置项");
    area.inputEl.addClass("obplugin-keys-text");

    const copy = actions.createEl("button", {
      cls: "clickable-icon",
      attr: { type: "button" },
    });
    setIcon(copy, "copy");
    attachTooltip(copy, "复制整段（含给 AI 的格式说明）");
    copy.addEventListener("click", () => {
      void navigator.clipboard
        .writeText(area.inputEl.value)
        .then(() => new Notice("已复制 Key 清单，可直接粘贴给 AI", 2500))
        .catch(() => new Notice("复制失败，请手动全选复制", 3000));
    });

    const download = actions.createEl("button", {
      cls: "clickable-icon",
      attr: { type: "button" },
    });
    setIcon(download, "download");
    attachTooltip(download, "下载为 .txt");
    download.addEventListener("click", () => {
      const url = URL.createObjectURL(
        new Blob([area.inputEl.value], { type: "text/plain;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "obplugin-theme-keys.txt";
      link.click();
      // 立刻 revoke 会让部分浏览器拿不到 Blob，留一小段时间再回收
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    const footer = this.contentEl.createDiv({ cls: "obplugin-keys-footer" });
    footer.createSpan({
      cls: "obplugin-keys-footer-text",
      text: "拿到 AI 返回的 JSON 后，可以直接在这里存成方案。",
    });
    const importButton = footer.createEl("button", {
      cls: "mod-cta obplugin-keys-import",
      text: "粘贴 AI 的 JSON 新建方案",
    });
    importButton.addEventListener("click", () => {
      new SchemeJsonModal(this.app, this.host).open();
    });

    // 打开后全选，用户直接 Ctrl/Cmd+C 就能复制，不用先点按钮
    const win = this.contentEl.ownerDocument.defaultView;
    win?.requestAnimationFrame(() => {
      area.inputEl.focus();
      area.inputEl.select();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
