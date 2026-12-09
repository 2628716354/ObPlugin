/**
 * 「样式设置」弹窗面板。
 *
 * 上游把界面挂在 Obsidian 原生设置页里（`CSSSettingsTab extends PluginSettingTab`）。
 * ObPlugin 的每个功能都不能自己注册设置页（`PluginSettingTab` 没有反注册 API），
 * 所以设置卡片上的按钮改成打开这个弹窗 —— 内容仍然是上游的 `SettingsMarkup`，
 * 样式类名、搜索、导入导出、折叠逻辑全部不变。
 */
import { App, Modal } from "obsidian";
import type { ParsedCSSSettings } from "../vendor/SettingHandlers";
import type { ErrorList } from "../vendor/Utils";
import { SettingsMarkup } from "../vendor/settingsView/SettingsMarkup";
import type { StyleSettingsPanelLike, StyleSettingsRuntime } from "../runtime";

export class StyleSettingsModal extends Modal implements StyleSettingsPanelLike {
  settingsMarkup: SettingsMarkup | null = null;

  private settings: ParsedCSSSettings[] = [];
  private errorList: ErrorList = [];

  constructor(
    app: App,
    private readonly runtime: StyleSettingsRuntime
  ) {
    super(app);
  }

  onOpen(): void {
    this.modalEl.addClass("obplugin-style-settings-modal");
    this.titleEl.setText("样式设置");
    this.runtime.registerPanel(this);
    this.display();
  }

  /** 上游 `CSSSettingsTab.display()` 的等价实现（ImportModal 导入成功后会调用） */
  display(): void {
    if (!this.settingsMarkup) {
      // 先塞入已解析的配置再 addChild，避免首帧闪一下「No style settings found」
      const markup = new SettingsMarkup(this.app, this.runtime, this.contentEl);
      markup.settings = this.settings;
      markup.errorList = this.errorList;
      this.settingsMarkup = this.runtime.addChild(markup);
      return;
    }
    this.settingsMarkup.setSettings(this.settings, this.errorList);
  }

  setSettings(settings: ParsedCSSSettings[], errorList: ErrorList): void {
    this.settings = settings;
    this.errorList = errorList;
    this.settingsMarkup?.setSettings(settings, errorList);
  }

  rerender(): void {
    this.settingsMarkup?.rerender();
  }

  onClose(): void {
    this.runtime.unregisterPanel(this);
    if (this.settingsMarkup) {
      this.runtime.removeChild(this.settingsMarkup);
      this.settingsMarkup = null;
    }
    this.contentEl.empty();
  }
}
