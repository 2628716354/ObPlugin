/**
 * 全局设置里的「斜杠命令」二级弹窗：拖拽排序 + 右侧眼睛切换显示。
 *
 * 原生 DOM，不把 Alpine 作用域带进 Modal（CSP 构建更稳）。
 * 隐藏只影响输入 `/` 时的补全菜单，手动输入完整命令仍然可用。
 * 排序复用 core/ui/sortable-list 通用组件（Pointer Events + transform）。
 */
import { App, Modal, Notice, setIcon } from "obsidian";
import type { SettingsHost } from "../../../core/feature";
import { SortableList } from "../../../core/ui/sortable-list";
import { attachTooltip } from "../../../core/ui/tooltip";
import {
  defaultSlashCommandPrefs,
  normalizeSlashCommandPrefs,
  prefsFromRows,
  SLASH_COMMANDS,
  type SlashCommandPrefs,
  type WikiCommandName,
} from "../logic/slash";
import { errorMessage } from "../../../core/errors";

interface CommandRow {
  name: WikiCommandName;
  el: HTMLElement;
  visible: boolean;
}

export class SlashCommandModal extends Modal {
  private readonly rows: CommandRow[] = [];
  private listEl!: HTMLElement;
  private sortable: SortableList | null = null;

  constructor(
    app: App,
    private readonly plugin: SettingsHost,
    private readonly onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-slash-modal");
    this.titleEl.setText("斜杠命令显示与顺序");

    const root = this.contentEl.createDiv({ cls: "obplugin-advanced" });
    // 说明固定在左上，两个快捷操作收成右上角的图标按钮（和命令能力弹窗一致）
    const head = root.createDiv({ cls: "obplugin-slash-head" });
    head.createEl("p", {
      cls: "obplugin-advanced-note",
      text: "拖拽左侧手柄调整顺序，点击右侧眼睛切换显示或隐藏；隐藏的命令仍可手动输入完整名称使用。关闭窗口即自动保存。",
    });

    const showAll = head.createEl("button", { cls: "obplugin-icon-btn", attr: { type: "button" } });
    setIcon(showAll, "eye");
    attachTooltip(showAll, "全部显示");
    showAll.addEventListener("click", () => {
      for (const row of this.rows) this.setVisible(row, true);
    });

    const reset = head.createEl("button", { cls: "obplugin-icon-btn", attr: { type: "button" } });
    setIcon(reset, "rotate-ccw");
    attachTooltip(reset, "恢复默认顺序与显示");
    reset.addEventListener("click", () => {
      this.buildRows(defaultSlashCommandPrefs());
    });

    this.listEl = root.createDiv({ cls: "obplugin-slash-pref-list" });
    // 与功能管理菜单共用 SortableList（事件委托在文档捕获阶段，先建行后建实例都行）。
    // 手柄选择器带上整行：左侧那颗 18px 的点太难点中，整行都能起拖更符合直觉；
    // 眼睛开关由 ignoreSelector 排除，点它仍然只切显示。
    this.buildRows(normalizeSlashCommandPrefs(this.plugin.settings.llm.slashCommands));
    this.sortable = new SortableList(this.listEl, {
      handleSelector: ".obplugin-slash-drag, .obplugin-slash-pref-row",
      ignoreSelector: ".obplugin-slash-eye",
      onReorder: (keys) => {
        const byKey = new Map(this.rows.map((row) => [row.name, row] as const));
        this.rows.length = 0;
        for (const key of keys) {
          const row = byKey.get(key as WikiCommandName);
          if (row) this.rows.push(row);
        }
      },
    });

  }

  /**
   * 关闭即保存：点 X / Esc / 遮罩都会走到这里。
   * 用 persist() 而不是原来的 save()，避免 save() 里的 this.close() 造成递归关闭。
   */
  onClose(): void {
    this.sortable?.destroy();
    this.sortable = null;
    void this.persist();
    this.contentEl.empty();
  }

  private buildRows(prefs: SlashCommandPrefs): void {
    this.listEl.empty();
    this.rows.length = 0;
    for (const name of prefs.order) {
      const info = SLASH_COMMANDS.find((command) => command.name === name);
      if (info) {
        this.addRow(info.name, info.usage, info.description, !prefs.hidden.includes(name));
      }
    }
  }

  private addRow(name: WikiCommandName, usage: string, description: string, visible: boolean): void {
    const row = this.listEl.createDiv({
      // 整行都能起拖（手柄选择器见 onOpen），左侧只留一颗视觉握把
      cls: "obplugin-slash-pref-row obplugin-sort-row",
      attr: { "data-sort-key": name },
    });
    const item: CommandRow = { name, el: row, visible };
    this.rows.push(item);

    // 左侧拖拽手柄；键盘上下键排序由 SortableList 统一处理
    const handle = row.createSpan({
      cls: "obplugin-slash-drag obplugin-sort-handle",
      attr: { role: "button", tabindex: "0" },
    });
    setIcon(handle, "grip-vertical");
    // 不用 aria-label：Obsidian 会生成 tooltip，指针捕获后会钉在原地
    handle.createSpan({ cls: "obplugin-sr-only", text: `拖拽排序 ${usage}` });

    const text = row.createDiv({ cls: "obplugin-slash-pref-text" });
    text.createDiv({ cls: "obplugin-slash-pref-usage", text: usage });
    text.createDiv({ cls: "obplugin-slash-pref-desc", text: description });

    // 右侧眼睛：睁眼显示 / 闭眼隐藏
    const eye = row.createSpan({
      cls: "obplugin-slash-eye",
      attr: { role: "button", tabindex: "0" },
    });
    this.setVisible(item, visible);

    const toggle = (): void => this.setVisible(item, !item.visible);
    eye.addEventListener("click", toggle);
    eye.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });
  }

  private setVisible(row: CommandRow, visible: boolean): void {
    row.visible = visible;
    row.el.toggleClass("is-hidden", !visible);
    const eye = row.el.querySelector<HTMLElement>(".obplugin-slash-eye");
    const usage = row.el.querySelector<HTMLElement>(".obplugin-slash-pref-usage")?.textContent ?? "";
    if (eye) {
      setIcon(eye, visible ? "eye" : "eye-off");
      // 统一走共享悬浮提示，不再写 aria-label（Obsidian 会再生成一层会残留的）。
      // 可读屏名称用隐藏文本承载。
      const text = `${visible ? "隐藏" : "显示"} ${usage}`;
      attachTooltip(eye, text);
      const sr = eye.querySelector<HTMLElement>(".obplugin-sr-only");
      if (sr) sr.textContent = text;
      else eye.createSpan({ cls: "obplugin-sr-only", text });
    }
  }

  /** 关闭时把当前顺序与显隐写回设置；静默保存，不再弹「已保存」提示 */
  private async persist(): Promise<void> {
    try {
      this.plugin.settings.llm.slashCommands = prefsFromRows(this.rows);
      await this.plugin.saveSettings();
      this.onSaved();
    } catch (error) {
      console.error("[obplugin] 保存斜杠命令设置失败", error);
      new Notice(`保存斜杠命令设置失败：${errorMessage(error)}`, 6000);
    }
  }
}
