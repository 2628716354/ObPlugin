/**
 * 全局设置里的「斜杠命令」二级弹窗：拖拽排序 + 右侧眼睛切换显示。
 *
 * 原生 DOM，不把 Alpine 作用域带进 Modal（CSP 构建更稳）。
 * 隐藏只影响输入 `/` 时的补全菜单，手动输入完整命令仍然可用。
 *
 * 排序用 Pointer Events + 纯 transform 预览：拖动过程中不动 DOM、不跑 FLIP，
 * 避免 dragover 高频回调里反复 getBoundingClientRect / insertBefore 导致卡顿。
 */
import { App, Modal, Notice, setIcon } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import {
  defaultSlashCommandPrefs,
  normalizeSlashCommandPrefs,
  prefsFromRows,
  SLASH_COMMANDS,
  type SlashCommandPrefs,
  type WikiCommandName,
} from "../logic/slash";

interface CommandRow {
  name: WikiCommandName;
  el: HTMLElement;
  visible: boolean;
}

interface PointerDrag {
  row: CommandRow;
  pointerId: number;
  startY: number;
  fromIndex: number;
  targetIndex: number;
  step: number;
}

export class SlashCommandModal extends Modal {
  private readonly rows: CommandRow[] = [];
  private listEl!: HTMLElement;
  private pointerDrag: PointerDrag | null = null;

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
      text: "拖拽左侧手柄调整顺序，点击右侧眼睛切换显示或隐藏；隐藏的命令仍可手动输入完整名称使用。关闭窗口即自动保存。",
    });

    this.listEl = root.createDiv({ cls: "obplugin-slash-pref-list" });
    this.buildRows(normalizeSlashCommandPrefs(this.plugin.settings.llm.slashCommands));

    const quick = root.createDiv({ cls: "obplugin-slash-pref-actions" });
    quick.createEl("button", { text: "全部显示" }).addEventListener("click", () => {
      for (const row of this.rows) this.setVisible(row, true);
    });
    quick.createEl("button", { text: "恢复默认" }).addEventListener("click", () => {
      this.buildRows(defaultSlashCommandPrefs());
    });
  }

  /**
   * 关闭即保存：点 X / Esc / 遮罩都会走到这里。
   * 用 persist() 而不是原来的 save()，避免 save() 里的 this.close() 造成递归关闭。
   */
  onClose(): void {
    void this.persist();
    this.contentEl.empty();
  }

  private buildRows(prefs: SlashCommandPrefs): void {
    this.pointerDrag = null;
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
    const row = this.listEl.createDiv({ cls: "obplugin-slash-pref-row" });
    row.dataset.name = name;
    const item: CommandRow = { name, el: row, visible };
    this.rows.push(item);

    // 左侧拖拽手柄；同时支持键盘上下键，避免只能用鼠标排序
    const handle = row.createSpan({
      cls: "obplugin-slash-drag",
      attr: { role: "button", tabindex: "0" },
    });
    setIcon(handle, "grip-vertical");
    // 不用 aria-label：Obsidian 会把它做成悬浮提示，指针捕获后提示会钉在原地。
    // 屏幕阅读器专用文本仍提供无障碍名称，但不会触发 tooltip。
    handle.createSpan({ cls: "obplugin-sr-only", text: `拖拽排序 ${usage}` });

    const beginDrag = (event: PointerEvent): void => {
      if (event.button !== 0 || this.pointerDrag) return;
      event.preventDefault();
      const index = this.rows.indexOf(item);
      if (index < 0) return;
      const gap = Number.parseFloat(getComputedStyle(this.listEl).rowGap) || 6;
      this.pointerDrag = {
        row: item,
        pointerId: event.pointerId,
        startY: event.clientY,
        fromIndex: index,
        targetIndex: index,
        step: row.offsetHeight + gap,
      };
      handle.setPointerCapture(event.pointerId);
      row.addClass("is-dragging");
    };

    const onDragMove = (event: PointerEvent): void => {
      const drag = this.pointerDrag;
      if (!drag || drag.pointerId !== event.pointerId || drag.row !== item) return;
      const min = -drag.fromIndex * drag.step;
      const max = (this.rows.length - 1 - drag.fromIndex) * drag.step;
      const offset = Math.max(min, Math.min(max, event.clientY - drag.startY));
      // 只改 transform：合成层位移，不触发列表重排
      row.style.transform = `translateY(${offset}px)`;
      const target = drag.fromIndex + Math.round(offset / drag.step);
      if (target !== drag.targetIndex) {
        drag.targetIndex = target;
        this.applyShift(drag.fromIndex, target, drag.step);
      }
    };

    const endDrag = (event: PointerEvent): void => {
      const drag = this.pointerDrag;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      this.pointerDrag = null;
      this.clearDragVisuals();
      if (drag.fromIndex !== drag.targetIndex) this.reorder(drag.fromIndex, drag.targetIndex);
    };

    handle.addEventListener("pointerdown", beginDrag);
    handle.addEventListener("pointermove", onDragMove);
    handle.addEventListener("pointerup", endDrag);
    handle.addEventListener("pointercancel", endDrag);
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
      eye.setAttribute("aria-label", `${visible ? "隐藏" : "显示"} ${usage}`);
    }
  }

  /** 让被跨过的行用 transform 让位；同样不碰 DOM 顺序 */
  private applyShift(from: number, to: number, step: number): void {
    for (let i = 0; i < this.rows.length; i += 1) {
      if (i === from) continue;
      const el = this.rows[i].el;
      let shift = 0;
      if (from < to && i > from && i <= to) shift = -step;
      else if (from > to && i >= to && i < from) shift = step;
      if (shift === 0) {
        el.removeClass("is-shifted");
        el.style.transform = "";
      } else {
        el.addClass("is-shifted");
        el.style.transform = `translateY(${shift}px)`;
      }
    }
  }

  private clearDragVisuals(): void {
    for (const item of this.rows) {
      item.el.removeClass("is-dragging", "is-shifted");
      item.el.style.transform = "";
    }
  }

  /** 松手时才真正重排一次 DOM；此时视觉位置已与最终顺序一致，无需补动画 */
  private reorder(from: number, to: number): void {
    const [moved] = this.rows.splice(from, 1);
    if (!moved) return;
    this.rows.splice(to, 0, moved);
    for (const item of this.rows) this.listEl.appendChild(item.el);
  }

  private move(el: HTMLElement, delta: number): void {
    const from = this.rows.findIndex((item) => item.el === el);
    if (from < 0) return;
    const to = from + delta;
    if (to < 0 || to >= this.rows.length) return;
    this.reorder(from, to);
  }

  /** 关闭时把当前顺序与显隐写回设置；静默保存，不再弹「已保存」提示 */
  private async persist(): Promise<void> {
    try {
      this.plugin.settings.llm.slashCommands = prefsFromRows(this.rows);
      await this.plugin.saveSettings();
      this.onSaved();
    } catch (error) {
      console.error("[obplugin] 保存斜杠命令设置失败", error);
      new Notice(`保存斜杠命令设置失败：${error instanceof Error ? error.message : String(error)}`, 6000);
    }
  }
}
