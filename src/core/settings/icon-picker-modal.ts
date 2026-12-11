/**
 * 图标选择器：网格预览 + 搜索，点一下即选中。
 *
 * 直接列出 `getIconIds()`（Obsidian 内置 + lucide），每格画真实图标 + 名字，
 * 避免让人凭记忆手填图标名。默认最多渲染 240 格，继续输入即可缩小范围。
 */
import { App, Modal, getIconIds, setIcon } from "obsidian";
import {
  displayIconName,
  filterIconChoices,
  normalizeIconChoices,
  type IconChoice,
} from "../icons";
import { attachTooltip } from "../ui/tooltip";

export class IconPickerModal extends Modal {
  private readonly choices: IconChoice[];
  private gridEl!: HTMLElement;

  constructor(
    app: App,
    private readonly current: string,
    private readonly defaultIcon: string,
    private readonly onPick: (icon: string | null) => void,
  ) {
    super(app);
    this.choices = normalizeIconChoices(getIconIds());
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-icon-modal");
    this.titleEl.setText("选择图标");

    const root = this.contentEl.createDiv({ cls: "obplugin-icon-picker" });
    // 搜索框与「恢复默认」固定在顶部，只有下面的图标网格滚动
    const head = root.createDiv({ cls: "obplugin-icon-head" });
    const search = head.createEl("input", {
      cls: "obplugin-input",
      attr: { type: "text", placeholder: "搜索图标名，例如 message、file、palette" },
    });
    attachTooltip(search, "按名字过滤；回车直接选中第一个");
    search.focus();

    const restore = head.createEl("button", {
      cls: "obplugin-icon-btn",
      attr: { type: "button" },
    });
    setIcon(restore, "rotate-ccw");
    attachTooltip(restore, `恢复默认图标（${displayIconName(this.defaultIcon)}）`);
    restore.addEventListener("click", () => {
      this.onPick(null);
      this.close();
    });

    this.gridEl = root.createDiv({ cls: "obplugin-icon-grid" });

    const apply = (): void => this.renderGrid(search.value);
    search.addEventListener("input", apply);
    search.addEventListener("keydown", (event) => {
      // 中文输入法选字时的回车不算确认
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter") return;
      event.preventDefault();
      const first = filterIconChoices(this.choices, search.value, 1)[0];
      if (!first) return;
      this.onPick(first.id);
      this.close();
    });

    apply();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderGrid(query: string): void {
    this.gridEl.empty();
    const matched = filterIconChoices(this.choices, query);
    if (matched.length === 0) {
      this.gridEl.createDiv({ cls: "obplugin-icon-empty", text: "没有匹配的图标" });
      return;
    }

    const currentName = displayIconName(this.current || this.defaultIcon);
    for (const choice of matched) {
      const cell = this.gridEl.createEl("button", {
        cls: "obplugin-icon-cell",
        attr: { type: "button" },
      });
      if (choice.name === currentName) cell.addClass("is-active");

      const glyph = cell.createSpan({ cls: "obplugin-icon-cell-glyph" });
      setIcon(glyph, choice.id);
      cell.createSpan({ cls: "obplugin-icon-cell-name", text: choice.name });
      attachTooltip(cell, choice.name);

      cell.addEventListener("click", () => {
        this.onPick(choice.id);
        this.close();
      });
    }
  }
}
