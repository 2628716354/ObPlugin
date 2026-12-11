/**
 * 功能卡片标题旁齿轮的入口与二级弹窗：管理该功能注册到 Obsidian 的命令与功能区图标。
 *
 * 每条改动立即生效（命令面板 / 功能区马上变化），关闭弹窗即保存完毕；
 * 命令 id 不变，隐藏后再显示，用户原先绑定的快捷键仍然有效。
 */
import { App, Modal, Notice, setIcon } from "obsidian";
import type ObPluginPlugin from "../../main";
import type { CapabilityView } from "../capability-registry";
import { normalizeCapabilityPref, type CapabilityPref } from "../capabilities";
import { attachTooltip, enhanceTooltips } from "../ui/tooltip";

/** 卡片标题旁的齿轮按钮（静态模板，由各功能 settingsCard() 直接拼进去） */
export function capabilityGear(featureId: string): string {
  return `
        <button
          class="obplugin-gear obplugin-card-gear"
          type="button"
          data-tip="命令与功能区图标"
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
  /** 只有功能区图标行有 */
  iconInput: HTMLInputElement | null;
  toggle: HTMLInputElement;
  toggleWrap: HTMLElement;
}

/** 图标名是否真的能渲染：Obsidian 的 setIcon 对不存在的名字静默画空白 */
function isValidIcon(name: string): boolean {
  const probe = document.createElement("span");
  setIcon(probe, name);
  return probe.innerHTML.trim().length > 0;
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
    this.titleEl.setText(`${this.featureName} · 命令与图标`);
    this.render();
  }

  onClose(): void {
    this.rows.length = 0;
    this.contentEl.empty();
  }

  private render(): void {
    this.contentEl.empty();
    this.rows.length = 0;

    const root = this.contentEl.createDiv({ cls: "obplugin-advanced" });
    const views = this.plugin.listCapabilities(this.featureId);
    if (views.length === 0) {
      root.createEl("p", {
        cls: "obplugin-advanced-note",
        text: "这个功能当前没有注册命令或功能区图标。若功能已停用，请先在插件名旁的齿轮里启用它。",
      });
      return;
    }

    root.createEl("p", {
      cls: "obplugin-advanced-note",
      text: "隐藏后立即从命令面板 / 功能区移除；改名与换图标也立即生效。命令 id 不变，重新显示后之前绑定的快捷键仍然有效。",
    });

    const commands = views.filter((view) => view.kind === "command");
    const ribbons = views.filter((view) => view.kind === "ribbon");
    if (commands.length > 0) this.buildSection(root, "命令面板", commands);
    if (ribbons.length > 0) this.buildSection(root, "功能区图标", ribbons);

    const actions = root.createDiv({ cls: "obplugin-slash-pref-actions" });
    const reset = actions.createEl("button", { text: "恢复默认" });
    reset.addEventListener("click", () => void this.reset());
    enhanceTooltips(this.contentEl);
  }

  private buildSection(root: HTMLElement, title: string, views: CapabilityView[]): void {
    root.createDiv({ cls: "obplugin-capability-section", text: title });
    for (const view of views) this.buildRow(root, view);
  }

  private buildRow(root: HTMLElement, view: CapabilityView): void {
    const el = root.createDiv({ cls: "obplugin-capability-row" });
    if (view.hidden) el.addClass("is-hidden");

    const labelInput = el.createEl("input", {
      cls: "obplugin-input obplugin-capability-name",
      attr: { type: "text" },
    });
    labelInput.value = view.label;
    labelInput.placeholder = view.defaultLabel;
    attachTooltip(labelInput, "显示名：命令出现在命令面板，图标出现在悬浮提示；清空即回到默认名");

    const iconInput = view.kind === "ribbon" ? el.createEl("input", { cls: "obplugin-input obplugin-capability-icon", attr: { type: "text" } }) : null;
    if (iconInput) {
      iconInput.value = view.icon;
      iconInput.placeholder = view.defaultIcon;
      attachTooltip(iconInput, "Obsidian 内置图标名，例如 message-square、file-text、palette；清空即回到默认图标");
    }

    const toggleWrap = el.createEl("label", { cls: "obplugin-switch" });
    const toggle = toggleWrap.createEl("input", { attr: { type: "checkbox" } });
    toggle.checked = !view.hidden;
    toggleWrap.createEl("span", { cls: "obplugin-slider" });
    attachTooltip(toggleWrap, view.hidden ? "点击显示" : "点击隐藏");

    const row: CapabilityRow = { view, el, labelInput, iconInput, toggle, toggleWrap };
    this.rows.push(row);

    labelInput.addEventListener("change", () => void this.commit(row));
    toggle.addEventListener("change", () => void this.commit(row));
    if (iconInput) {
      iconInput.addEventListener("change", () => {
        const value = iconInput.value.trim();
        if (value && value !== view.defaultIcon && !isValidIcon(value)) {
          new Notice(`未找到图标「${value}」，请填写 Obsidian 内置图标名（如 message-square）`, 6000);
          iconInput.value = view.icon;
          return;
        }
        void this.commit(row);
      });
    }
  }

  /** 把一行当前值写回设置（只存与默认值不同的部分），并立即重挂载 */
  private async commit(row: CapabilityRow): Promise<void> {
    const label = row.labelInput.value.trim();
    // 清空等于「用默认名」：把输入框也显示回默认值，避免让人以为存了个空名字
    if (!label) row.labelInput.value = row.view.defaultLabel;

    const icon = row.iconInput?.value.trim() ?? "";
    const pref: CapabilityPref = {};
    if (!row.toggle.checked) pref.hidden = true;
    const effectiveLabel = row.labelInput.value.trim();
    if (effectiveLabel && effectiveLabel !== row.view.defaultLabel) pref.label = effectiveLabel;
    if (icon && icon !== row.view.defaultIcon) pref.icon = icon;

    const normalized = normalizeCapabilityPref(pref);
    const empty = Object.keys(normalized).length === 0;
    try {
      await this.plugin.setCapability(this.featureId, row.view.key, empty ? null : normalized);
      row.el.toggleClass("is-hidden", !row.toggle.checked);
      attachTooltip(row.toggleWrap, row.toggle.checked ? "点击隐藏" : "点击显示");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`保存失败：${message}`, 8000);
    }
  }

  private async reset(): Promise<void> {
    try {
      await this.plugin.resetCapabilities(this.featureId);
      new Notice("已恢复默认命令与图标", 3000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`恢复默认失败：${message}`, 8000);
    }
    this.render();
  }
}
