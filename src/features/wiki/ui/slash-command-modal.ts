/**
 * 全局设置里的「斜杠命令」二级弹窗：拖拽排序 + 右侧眼睛切换显示。
 *
 * 原生 DOM，不把 Alpine 作用域带进 Modal（CSP 构建更稳）。
 * 隐藏只影响输入 `/` 时的补全菜单，手动输入完整命令仍然可用。
 */
import { App, Modal, Notice, setIcon } from "obsidian";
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
  visible: boolean;
}

export class SlashCommandModal extends Modal {
  private readonly rows: CommandRow[] = [];
  private listEl!: HTMLElement;
  private dragging: HTMLElement | null = null;
  /** 上一次预览时拖拽行落在数组中的位置；位置没变就不动 DOM */
  private dropIndex = -1;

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
      text: "拖拽左侧手柄调整顺序，点击右侧眼睛切换显示或隐藏；隐藏的命令仍可手动输入完整名称使用。",
    });

    this.listEl = root.createDiv({ cls: "obplugin-slash-pref-list" });
    this.buildRows(normalizeSlashCommandPrefs(this.plugin.settings.llm.slashCommands));

    // 整块弹窗都声明「可放置」：否则鼠标移到行间隙或拖拽行自身时，
    // 浏览器会因 dragover 没被取消而显示禁止图标
    const allowDrop = (event: DragEvent): void => {
      if (!this.dragging) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    };
    this.modalEl.addEventListener("dragenter", allowDrop);
    this.modalEl.addEventListener("dragover", allowDrop);
    this.modalEl.addEventListener("drop", (event) => {
      if (!this.dragging) return;
      event.preventDefault();
      this.endDrag();
    });

    const quick = root.createDiv({ cls: "obplugin-slash-pref-actions" });
    quick.createEl("button", { text: "全部显示" }).addEventListener("click", () => {
      for (const row of this.rows) this.setVisible(row, true);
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
    this.dragging = null;
    this.dropIndex = -1;
    for (const name of prefs.order) {
      const info = SLASH_COMMANDS.find((command) => command.name === name);
      if (info) {
        this.addRow(info.name, info.usage, info.description, !prefs.hidden.includes(name));
      }
    }
  }

  private addRow(name: WikiCommandName, usage: string, description: string, visible: boolean): void {
    const row = this.listEl.createDiv({ cls: "obplugin-slash-pref-row" });
    row.dataset.name = name;

    // 左侧拖拽手柄；同时支持键盘上下键，避免只能用鼠标排序
    const handle = row.createSpan({
      cls: "obplugin-slash-drag",
      attr: {
        role: "button",
        tabindex: "0",
        draggable: "true",
        "aria-label": `拖拽排序 ${usage}`,
      },
    });
    setIcon(handle, "grip-vertical");
    handle.addEventListener("dragstart", (event) => {
      this.dragging = row;
      row.addClass("is-dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        // Firefox 需要设置数据才会真正启动拖放
        event.dataTransfer.setData("text/plain", name);
      }
    });
    handle.addEventListener("dragend", () => this.endDrag());
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      this.move(row, event.key === "ArrowUp" ? -1 : 1);
    });

    const text = row.createDiv({ cls: "obplugin-slash-pref-text" });
    text.createDiv({ cls: "obplugin-slash-pref-usage", text: usage });
    text.createDiv({ cls: "obplugin-slash-pref-desc", text: description });

    // 右侧眼睛：睁眼显示 / 闭眼隐藏
    const eye = row.createSpan({
      cls: "obplugin-slash-eye",
      attr: { role: "button", tabindex: "0" },
    });
    const item: CommandRow = { name, el: row, visible };
    this.rows.push(item);
    this.setVisible(item, visible);

    const toggle = (): void => this.setVisible(item, !item.visible);
    eye.addEventListener("click", toggle);
    eye.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggle();
    });

    row.addEventListener("dragover", (event) => {
      if (!this.dragging || this.dragging === row) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

      // 在「不含拖拽行」的列表里算出落点，直接把拖拽行移过去做实时预览
      const others = this.rows.filter((item) => item.el !== this.dragging);
      const target = others.findIndex((item) => item.el === row);
      if (target < 0) return;
      const after = event.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
      const insertAt = target + (after ? 1 : 0);
      if (insertAt === this.dropIndex) return;
      this.dropIndex = insertAt;

      const before = new Map(
        this.rows.map((item) => [item.el, item.el.getBoundingClientRect()] as const),
      );
      this.listEl.insertBefore(this.dragging, others[insertAt]?.el ?? null);
      this.syncRowsFromDom();
      this.animateFrom(before);
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      // 顺序在 dragover 里已经预览到位，这里只收尾
      this.endDrag();
    });
  }

  private setVisible(row: CommandRow, visible: boolean): void {
    row.visible = visible;
    row.el.toggleClass("is-hidden", !visible);
    const eye = row.el.querySelector<HTMLElement>(".obplugin-slash-eye");
    const usage = row.el.querySelector<HTMLElement>(".obplugin-slash-pref-usage")?.textContent ?? "";
    if (eye) {
      setIcon(eye, visible ? "eye" : "eye-off");
      eye.setAttribute("aria-label", `${visible ? "隐藏" : "显示"} ${usage}`);
    }
  }

  /** FLIP：让其它行从旧位置平滑滑到新位置，而不是瞬间跳变 */
  private animateFrom(before: Map<HTMLElement, DOMRect>): void {
    const moved: HTMLElement[] = [];
    for (const row of this.rows) {
      const previous = before.get(row.el);
      if (!previous) continue;
      const delta = previous.top - row.el.getBoundingClientRect().top;
      if (Math.abs(delta) < 1) continue;
      row.el.addClass("is-flipping");
      row.el.style.transform = `translateY(${delta}px)`;
      moved.push(row.el);
    }
    if (moved.length === 0) return;
    requestAnimationFrame(() => {
      for (const el of moved) {
        el.removeClass("is-flipping");
        el.style.transform = "";
      }
    });
  }

  private endDrag(): void {
    this.dragging?.removeClass("is-dragging");
    this.dragging = null;
    this.dropIndex = -1;
    this.syncRowsFromDom();
  }

  /** 按当前 DOM 顺序重排 rows，保存时直接取 rows 顺序 */
  private syncRowsFromDom(): void {
    const byElement = new Map(this.rows.map((row) => [row.el, row]));
    const ordered: CommandRow[] = [];
    for (const el of Array.from(this.listEl.children)) {
      const row = byElement.get(el as HTMLElement);
      if (row) ordered.push(row);
    }
    this.rows.length = 0;
    this.rows.push(...ordered);
  }

  private move(el: HTMLElement, delta: number): void {
    const index = this.rows.findIndex((row) => row.el === el);
    if (index < 0) return;
    const target = index + delta;
    if (target < 0 || target >= this.rows.length) return;
    const before = new Map(
      this.rows.map((item) => [item.el, item.el.getBoundingClientRect()] as const),
    );
    const sibling = this.rows[target].el;
    this.listEl.insertBefore(el, delta < 0 ? sibling : sibling.nextSibling);
    this.syncRowsFromDom();
    this.animateFrom(before);
  }

  private async save(): Promise<void> {
    const prefs: SlashCommandPrefs = normalizeSlashCommandPrefs({
      hidden: this.rows.filter((row) => !row.visible).map((row) => row.name),
      order: this.rows.map((row) => row.name),
    });
    this.plugin.settings.llm.slashCommands = prefs;
    await this.plugin.saveSettings();
    this.onSaved();
    new Notice("斜杠命令设置已保存", 3000);
    this.close();
  }
}
