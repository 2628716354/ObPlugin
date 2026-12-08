/**
 * 全局设置里的「斜杠命令」二级弹窗：勾选是否显示、上下调整补全顺序。
 *
 * 原生 DOM，不把 Alpine 作用域带进 Modal（CSP 构建更稳）。
 * 隐藏只影响输入 `/` 时的补全菜单，手动输入完整命令仍然可用。
 */
import { App, Modal, Notice } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import {
  defaultSlashCommandPrefs,
  normalizeSlashCommandPrefs,
  SLASH_COMMANDS,
  type SlashCommandPrefs,
  type WikiCommandName,
} from "../logic/slash";

interface CommandRow {
  name: WikiCommandName;
  el: HTMLElement;
  checkbox: HTMLInputElement;
}

export class SlashCommandModal extends Modal {
  private readonly rows: CommandRow[] = [];
  private listEl!: HTMLElement;

  constructor(
    app: App,
    private readonly plugin: FeatureHost,
    private readonly onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-slash-modal");
    this.titleEl.setText("斜杠命令显示与顺序");

    const root = this.contentEl.createDiv({ cls: "obplugin-advanced" });
    root.createEl("p", {
      cls: "obplugin-advanced-note",
      text: "这里只调整输入 / 时的补全菜单；隐藏的命令仍可手动输入完整名称使用。用 ↓ / ↑ 调整顺序。",
    });

    this.listEl = root.createDiv({ cls: "obplugin-slash-pref-list" });
    this.buildRows(normalizeSlashCommandPrefs(this.plugin.settings.llm.slashCommands));

    const quick = root.createDiv({ cls: "obplugin-slash-pref-actions" });
    quick.createEl("button", { text: "全部显示" }).addEventListener("click", () => {
      for (const row of this.rows) {
        row.checkbox.checked = true;
        row.el.removeClass("is-hidden");
      }
    });
    quick.createEl("button", { text: "恢复默认" }).addEventListener("click", () => {
      this.buildRows(defaultSlashCommandPrefs());
    });

    const actions = root.createDiv({ cls: "obplugin-chat-modal-actions" });
    actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
    actions
      .createEl("button", { text: "保存", cls: "mod-cta" })
      .addEventListener("click", () => void this.save());
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private buildRows(prefs: SlashCommandPrefs): void {
    this.listEl.empty();
    this.rows.length = 0;
    for (const name of prefs.order) {
      const info = SLASH_COMMANDS.find((command) => command.name === name);
      if (info) this.addRow(info.name, info.usage, info.description, !prefs.hidden.includes(name));
    }
  }

  private addRow(name: WikiCommandName, usage: string, description: string, visible: boolean): void {
    const row = this.listEl.createDiv({ cls: "obplugin-slash-pref-row" });
    row.toggleClass("is-hidden", !visible);

    const check = row.createEl("input", { type: "checkbox", cls: "obplugin-slash-pref-check" });
    check.checked = visible;
    check.setAttribute("aria-label", `显示 ${usage}`);
    check.addEventListener("change", () => row.toggleClass("is-hidden", !check.checked));

    const text = row.createDiv({ cls: "obplugin-slash-pref-text" });
    text.createDiv({ cls: "obplugin-slash-pref-usage", text: usage });
    text.createDiv({ cls: "obplugin-slash-pref-desc", text: description });

    const buttons = row.createDiv({ cls: "obplugin-slash-pref-move" });
    // 用 DOM 节点定位当前下标：重排后按钮闭包里缓存的 index 会过期
    buttons
      .createEl("button", { text: "↑", type: "button", title: "上移" })
      .addEventListener("click", () => this.move(row, -1));
    buttons
      .createEl("button", { text: "↓", type: "button", title: "下移" })
      .addEventListener("click", () => this.move(row, 1));

    this.rows.push({ name, el: row, checkbox: check });
  }

  /** 移动 DOM 节点并同步 rows 顺序 */
  private move(el: HTMLElement, delta: number): void {
    const index = this.rows.findIndex((row) => row.el === el);
    if (index < 0) return;
    const target = index + delta;
    if (target < 0 || target >= this.rows.length) return;

    const row = this.rows[index];
    const sibling = this.rows[target];
    if (delta < 0) this.listEl.insertBefore(row.el, sibling.el);
    else this.listEl.insertBefore(row.el, sibling.el.nextSibling);

    this.rows.splice(target, 0, this.rows.splice(index, 1)[0]);
  }

  private async save(): Promise<void> {
    const prefs: SlashCommandPrefs = normalizeSlashCommandPrefs({
      hidden: this.rows.filter((row) => !row.checkbox.checked).map((row) => row.name),
      order: this.rows.map((row) => row.name),
    });
    this.plugin.settings.llm.slashCommands = prefs;
    await this.plugin.saveSettings();
    this.onSaved();
    new Notice("斜杠命令设置已保存", 3000);
    this.close();
  }
}
