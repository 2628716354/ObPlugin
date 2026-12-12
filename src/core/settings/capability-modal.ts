/**
 * 功能卡片标题旁齿轮的入口与二级弹窗：管理该功能注册到 Obsidian 的命令与功能区图标。
 *
 * 每条改动立即生效（命令面板 / 功能区马上变化），关闭弹窗即保存完毕；
 * 命令 id 不变，隐藏后再显示，用户原先绑定的快捷键仍然有效。
 *
 * 说明文字只挂在每行最前面的 ⓘ 图标上：提示不压在输入框上，避免遮挡输入与列表；
 * 图标用带预览的选择器（IconPickerModal），不再手填图标名。
 */
import { App, Modal, Notice, setIcon } from "obsidian";
import type ObPluginPlugin from "../../main";
import type { CapabilityView } from "../capability-registry";
import { normalizeCapabilityPref, type CapabilityPref } from "../capabilities";
import { displayIconName } from "../icons";
import { addInfoIcon, attachTooltip, enhanceTooltips } from "../ui/tooltip";
import { IconPickerModal } from "./icon-picker-modal";
import { errorMessage } from "../errors";

/** 卡片标题旁的齿轮按钮（静态模板，由各功能 settingsCard() 直接拼进去） */
export function capabilityGear(featureId: string): string {
  return `
        <button
          class="obplugin-gear obplugin-card-gear"
          type="button"
          data-feature-id="${featureId}"
          x-on:click="openCapabilities('${featureId}')"
        >
          <span class="obplugin-sr-only">命令与功能区图标</span>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
          </svg>
        </button>`;
}

interface CapabilityRow {
  view: CapabilityView;
  el: HTMLElement;
  labelInput: HTMLInputElement;
  /** 当前选中的图标 id；空串表示沿用默认（只有功能区图标行有） */
  icon: string;
  glyph: HTMLElement | null;
  iconNameEl: HTMLElement | null;
  iconBtn: HTMLElement | null;
  toggle: HTMLInputElement;
  toggleWrap: HTMLElement;
}

export class CapabilityModal extends Modal {
  private readonly rows: CapabilityRow[] = [];

  constructor(
    app: App,
    private readonly plugin: ObPluginPlugin,
    private readonly featureId: string,
    private readonly featureName: string,
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-capability-modal");
    this.titleEl.setText(`${this.featureName} · 命令 / 图标 / 菜单`);
    this.render();
  }

  onClose(): void {
    this.rows.length = 0;
    this.contentEl.empty();
  }

  private render(): void {
    this.contentEl.empty();
    this.rows.length = 0;

    const root = this.contentEl.createDiv({ cls: "obplugin-advanced obplugin-capability-root" });
    const views = this.plugin.listCapabilities(this.featureId);
    if (views.length === 0) {
      root.createEl("p", {
        cls: "obplugin-advanced-note",
        text: "这个功能当前没有注册命令、功能区图标或右键菜单。若功能已停用，请先在插件名旁的齿轮里启用它。",
      });
      return;
    }

    // 说明与「恢复默认」固定在顶部（只有下面的列表滚动），右上角只放一个图标按钮
    const head = root.createDiv({ cls: "obplugin-capability-head" });
    head.createEl("p", {
      cls: "obplugin-advanced-note",
      text: "名称显示在命令面板 / 图标悬浮提示 / 右键菜单里，清空即回到默认名；隐藏后立即从命令面板 / 功能区 / 右键菜单移除，改名与换图标也立即生效。命令 id 不变，重新显示后之前绑定的快捷键仍然有效。",
    });
    const restore = head.createEl("button", {
      cls: "obplugin-icon-btn obplugin-capability-restore",
      attr: { type: "button" },
    });
    setIcon(restore, "rotate-ccw");
    attachTooltip(restore, "恢复默认：清掉该功能的隐藏 / 改名 / 换图标");
    restore.addEventListener("click", () => void this.reset());

    const list = root.createDiv({ cls: "obplugin-capability-list" });
    const commands = views.filter((view) => view.kind === "command");
    const ribbons = views.filter((view) => view.kind === "ribbon");
    const menus = views.filter((view) => view.kind === "menu");
    if (commands.length > 0) this.buildSection(list, "命令面板", commands);
    if (ribbons.length > 0) this.buildSection(list, "功能区图标", ribbons);
    if (menus.length > 0) this.buildSection(list, "右键菜单", menus);

    enhanceTooltips(this.contentEl);
  }

  private buildSection(root: HTMLElement, title: string, views: CapabilityView[]): void {
    root.createDiv({ cls: "obplugin-capability-section", text: title });
    for (const view of views) this.buildRow(root, view);
  }

  private buildRow(root: HTMLElement, view: CapabilityView): void {
    const el = root.createDiv({ cls: "obplugin-capability-row" });
    if (view.hidden) el.addClass("is-hidden");

    // 每行只放这一行独有的信息（id）；通用规则都在顶部说明里，逐行重复等于噪音
    const info = addInfoIcon(
      el,
      view.kind === "ribbon"
        ? [`图标 id：${displayIconName(view.icon)}`]
        : [
            `${view.kind === "menu" ? "菜单 id" : "命令 id"}：${view.key.replace(/^(command|menu):/, "")}`,
          ],
    );
    if (info) el.prepend(info);

    const labelInput = el.createEl("input", {
      cls: "obplugin-input obplugin-capability-name",
      attr: { type: "text" },
    });
    labelInput.value = view.label;
    labelInput.placeholder = view.defaultLabel;

    let iconBtn: HTMLElement | null = null;
    let glyph: HTMLElement | null = null;
    let iconNameEl: HTMLElement | null = null;
    if (view.kind === "ribbon") {
      iconBtn = el.createEl("button", { cls: "obplugin-icon-select", attr: { type: "button" } });
      glyph = iconBtn.createSpan({ cls: "obplugin-icon-select-glyph" });
      iconNameEl = iconBtn.createSpan({ cls: "obplugin-icon-select-name" });
    }

    const toggleWrap = el.createEl("label", { cls: "obplugin-switch" });
    const toggle = toggleWrap.createEl("input", { attr: { type: "checkbox" } });
    toggle.checked = !view.hidden;
    toggleWrap.createEl("span", { cls: "obplugin-slider" });
    attachTooltip(toggleWrap, view.hidden ? "点击显示" : "点击隐藏");

    const row: CapabilityRow = {
      view,
      el,
      labelInput,
      // 与默认值同名（lucide- 前缀差异不算改动）时按「未改」处理
      icon: displayIconName(view.icon) === displayIconName(view.defaultIcon) ? "" : view.icon,
      glyph,
      iconNameEl,
      iconBtn,
      toggle,
      toggleWrap,
    };
    this.rows.push(row);
    this.refreshIcon(row);

    labelInput.addEventListener("change", () => void this.commit(row));
    toggle.addEventListener("change", () => void this.commit(row));
    iconBtn?.addEventListener("click", () => {
      new IconPickerModal(this.app, row.icon || view.defaultIcon, view.defaultIcon, (picked) => {
        row.icon = picked ?? "";
        this.refreshIcon(row);
        void this.commit(row);
      }).open();
    });
  }

  /** 按钮上的实时预览：图标 + 名字，跟选择器里的格子一致 */
  private refreshIcon(row: CapabilityRow): void {
    if (!row.glyph || !row.iconNameEl || !row.iconBtn) return;
    const icon = row.icon || row.view.defaultIcon;
    row.glyph.empty();
    // 用 Obsidian 的 setIcon 画真实图标，避免自己维护一份图标表
    setIcon(row.glyph, icon);
    row.iconNameEl.setText(displayIconName(icon));
    attachTooltip(row.iconBtn, ["点击选择图标", `当前：${displayIconName(icon)}`]);
  }

  /** 把一行当前值写回设置（只存与默认值不同的部分），并立即重挂载 */
  private async commit(row: CapabilityRow): Promise<void> {
    const label = row.labelInput.value.trim();
    // 清空等于「用默认名」：把输入框也显示回默认值，避免让人以为存了个空名字
    if (!label) row.labelInput.value = row.view.defaultLabel;

    const pref: CapabilityPref = {};
    if (!row.toggle.checked) pref.hidden = true;
    const effectiveLabel = row.labelInput.value.trim();
    if (effectiveLabel && effectiveLabel !== row.view.defaultLabel) pref.label = effectiveLabel;
    if (row.icon && displayIconName(row.icon) !== displayIconName(row.view.defaultIcon)) {
      pref.icon = row.icon;
    }

    const normalized = normalizeCapabilityPref(pref);
    const empty = Object.keys(normalized).length === 0;
    try {
      await this.plugin.setCapability(this.featureId, row.view.key, empty ? null : normalized);
      row.el.toggleClass("is-hidden", !row.toggle.checked);
      attachTooltip(row.toggleWrap, row.toggle.checked ? "点击隐藏" : "点击显示");
    } catch (error) {
      const message = errorMessage(error);
      new Notice(`保存失败：${message}`, 8000);
    }
  }

  private async reset(): Promise<void> {
    try {
      await this.plugin.resetCapabilities(this.featureId);
      new Notice("已恢复默认命令与图标", 3000);
    } catch (error) {
      const message = errorMessage(error);
      new Notice(`恢复默认失败：${message}`, 8000);
    }
    this.render();
  }
}
