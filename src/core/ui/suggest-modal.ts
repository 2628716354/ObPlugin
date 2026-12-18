/**
 * 自研选择器弹窗（替代 Obsidian 的 `SuggestModal` / `FuzzySuggestModal`）。
 *
 * 保留原有使用方式：子类实现 `getSuggestions` / `renderSuggestion` /
 * `onChooseSuggestion`（或 Fuzzy 版的 `getItems` / `getItemText` /
 * `onChooseItem`），输入即过滤，↑↓ 选择、Enter 确认、Esc / 点遮罩关闭。
 */
import type { App } from "obsidian";
import { Modal } from "./modal";

export interface SuggestInstruction {
  command: string;
  purpose: string;
}

const MAX_SUGGESTIONS = 100;

export class SuggestModal<T> extends Modal {
  private readonly inputEl: HTMLInputElement;
  private readonly listEl: HTMLElement;
  private readonly footerEl: HTMLElement;
  private items: T[] = [];
  private activeIndex = 0;
  private placeholder = "";
  private instructions: SuggestInstruction[] = [];

  constructor(app: App) {
    super(app);
    this.modalEl.classList.add("obplugin-suggest-modal");
    this.headerEl.classList.add("is-hidden");

    const root = this.contentEl.ownerDocument.createElement("div");
    root.className = "obplugin-suggest";

    this.inputEl = root.ownerDocument.createElement("input");
    this.inputEl.type = "text";
    this.inputEl.className = "obplugin-suggest-input";
    this.inputEl.autocomplete = "off";
    this.inputEl.spellcheck = false;

    this.listEl = root.ownerDocument.createElement("div");
    this.listEl.className = "obplugin-suggest-list";
    this.listEl.setAttribute("role", "listbox");

    this.footerEl = root.ownerDocument.createElement("div");
    this.footerEl.className = "obplugin-suggest-footer";

    root.append(this.inputEl, this.listEl, this.footerEl);
    this.contentEl.appendChild(root);

    this.inputEl.addEventListener("input", () => this.query(this.inputEl.value));
    this.inputEl.addEventListener("keydown", (event) => this.handleInputKeydown(event));
  }

  setPlaceholder(text: string): void {
    this.placeholder = text;
    this.inputEl.placeholder = text;
  }

  setInstructions(instructions: SuggestInstruction[]): void {
    this.instructions = instructions;
    this.renderFooter();
  }

  getSuggestions(_query: string): T[] {
    return [];
  }

  renderSuggestion(item: T, el: HTMLElement): void {
    el.textContent = String(item);
  }

  onChooseSuggestion(_item: T, _evt: MouseEvent | KeyboardEvent): void {}

  onOpen(): void {
    this.inputEl.value = "";
    this.query("");
    const win = this.inputEl.ownerDocument.defaultView;
    win?.setTimeout(() => {
      if (this.containerEl.isConnected) this.inputEl.focus();
    }, 0);
  }

  private handleInputKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      this.setActive(this.activeIndex + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      this.setActive(this.activeIndex - 1);
      return;
    }
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      this.choose(this.activeIndex, event);
    }
  }

  private query(text: string): void {
    const all = this.getSuggestions(text);
    this.items = all.slice(0, MAX_SUGGESTIONS);
    this.activeIndex = 0;
    this.renderList();
  }

  private renderList(): void {
    this.listEl.textContent = "";
    if (this.items.length === 0) {
      const empty = this.listEl.ownerDocument.createElement("div");
      empty.className = "obplugin-suggest-empty";
      empty.textContent = "没有匹配结果";
      this.listEl.appendChild(empty);
      return;
    }
    this.items.forEach((item, index) => {
      const el = this.listEl.ownerDocument.createElement("div");
      el.className = "obplugin-suggest-item";
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", index === this.activeIndex ? "true" : "false");
      if (index === this.activeIndex) el.classList.add("is-active");
      this.renderSuggestion(item, el);
      el.addEventListener("pointermove", () => this.setActive(index));
      el.addEventListener("click", (event) => this.choose(index, event));
      this.listEl.appendChild(el);
    });
  }

  private renderFooter(): void {
    this.footerEl.textContent = "";
    for (const item of this.instructions) {
      const hint = this.footerEl.ownerDocument.createElement("span");
      hint.className = "obplugin-suggest-hint";
      const key = hint.ownerDocument.createElement("kbd");
      key.textContent = item.command;
      hint.appendChild(key);
      hint.append(` ${item.purpose}`);
      this.footerEl.appendChild(hint);
    }
    this.footerEl.classList.toggle("is-hidden", this.instructions.length === 0);
  }

  private setActive(index: number): void {
    if (this.items.length === 0) return;
    const next = (index + this.items.length) % this.items.length;
    if (next === this.activeIndex) return;
    const previous = this.listEl.children[this.activeIndex];
    previous?.classList.remove("is-active");
    previous?.setAttribute("aria-selected", "false");
    this.activeIndex = next;
    const current = this.listEl.children[next];
    current?.classList.add("is-active");
    current?.setAttribute("aria-selected", "true");
    current?.scrollIntoView({ block: "nearest" });
  }

  private choose(index: number, event: MouseEvent | KeyboardEvent): void {
    const item = this.items[index];
    if (item === undefined) return;
    this.close();
    this.onChooseSuggestion(item, event);
  }
}

/** 模糊子序列打分：字符按顺序命中即可；连续命中、靠前命中得分更高 */
export function fuzzyScore(query: string, text: string): number | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const haystack = text.toLowerCase();
  let cursor = 0;
  let score = 0;
  let streak = 0;
  for (const char of needle) {
    const found = haystack.indexOf(char, cursor);
    if (found === -1) return null;
    streak = found === cursor ? streak + 1 : 0;
    score += 1 + streak * 0.5 - Math.min(found - cursor, 8) * 0.05;
    cursor = found + 1;
  }
  return score;
}

export class FuzzySuggestModal<T> extends SuggestModal<T> {
  getItems(): T[] {
    return [];
  }

  getItemText(item: T): string {
    return String(item);
  }

  onChooseItem(_item: T, _evt: MouseEvent | KeyboardEvent): void {}

  override getSuggestions(query: string): T[] {
    const items = this.getItems();
    if (!query.trim()) return items;
    return items
      .map((item, index) => ({ item, index, score: fuzzyScore(query, this.getItemText(item)) }))
      .filter((entry): entry is { item: T; index: number; score: number } => entry.score !== null)
      .sort((left, right) => right.score - left.score || left.index - right.index)
      .map((entry) => entry.item);
  }

  override renderSuggestion(item: T, el: HTMLElement): void {
    el.textContent = this.getItemText(item);
  }

  override onChooseSuggestion(item: T, evt: MouseEvent | KeyboardEvent): void {
    this.onChooseItem(item, evt);
  }
}
