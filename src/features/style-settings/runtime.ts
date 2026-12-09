/**
 * 「样式设置」运行时：上游 `obsidian-style-settings/src/main.ts` 的移植。
 *
 * 与上游的差异只有「宿主接管」这一层：
 * - 上游是 `class CSSSettingsPlugin extends Plugin`，这里改成普通类，
 *   生命周期由 FeatureModule 的 `start()` / `stop()` 驱动；
 * - `loadData` / `saveData` 落到 ObPlugin 自己的 data.json（`settings.styleSettings`）；
 * - `addCommand` / `removeCommand` / `addChild` / `removeChild` / `registerView`
 *   由 FeatureHost 转发（Obsidian 的 Plugin 实例本来就实现了这些）；
 * - 不再注册原生设置页（`PluginSettingTab` 没有对应的移除 API），
 *   面板改为「设置卡片按钮 / 命令 → 弹窗」，另保留上游的侧边栏视图。
 *
 * 解析、校验、CSS 变量下发、class 切换、导入导出全部沿用 vendor 下的上游实现。
 */
import type { App, Command, Component, EventRef, View, WorkspaceLeaf } from "obsidian";
import type CSSSettingsPlugin from "./vendor/main";
import type { CSSVarValues, StyleSettingsPanel } from "./vendor/main";
import { CSSSettingsManager, type SettingValue } from "./vendor/SettingsManager";
import type { ClassToggle, CSSSetting, ParsedCSSSettings } from "./vendor/SettingHandlers";
import { nameRegExp, settingRegExp, type ErrorList } from "./vendor/Utils";
import { validateAndNormalizeSetting, type ValidationWarning } from "./vendor/SettingsValidation";
import { SettingType } from "./vendor/settingsView/SettingComponents/types";
import { SettingsView, viewType } from "./vendor/settingsView/SettingsView";
import detectIndent from "detect-indent";
import yaml from "js-yaml";

/** 运行时需要宿主提供的能力（由 FeatureHost 适配而来） */
export interface StyleSettingsHost {
  app: App;
  /** 读值之前的准备工作（例如从独立 Style Settings 插件搬数据），只跑一次 */
  beforeLoad?(): Promise<void>;
  /** 读取已保存的 `section@@setting` 值 */
  readValues(): Record<string, SettingValue>;
  /** 写回内存中的设置值（落盘由宿主自行合并/去抖） */
  writeValues(values: Record<string, SettingValue>): void;
  addCommand(command: Command): Command;
  removeCommand(commandId: string): void;
  registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
  addChild<T extends Component>(component: T): T;
  removeChild<T extends Component>(component: T): T;
}

/** 面板注册表：上游只有一个设置页，这里可能有「弹窗 + 侧边栏」多个实例 */
export interface StyleSettingsPanelLike {
  setSettings(settings: ParsedCSSSettings[], errorList: ErrorList): void;
  rerender(): void;
  display?(): void;
}

class PanelHub implements StyleSettingsPanel {
  settingsMarkup: unknown = null;
  private readonly panels = new Set<StyleSettingsPanelLike>();

  get size(): number {
    return this.panels.size;
  }

  add(panel: StyleSettingsPanelLike): void {
    this.panels.add(panel);
  }

  remove(panel: StyleSettingsPanelLike): void {
    this.panels.delete(panel);
  }

  setSettings(settings: ParsedCSSSettings[], errorList: ErrorList): void {
    for (const panel of [...this.panels]) panel.setSettings(settings, errorList);
  }

  rerender(): void {
    for (const panel of [...this.panels]) panel.rerender();
  }

  display(): void {
    for (const panel of [...this.panels]) panel.display?.();
  }
}

export class StyleSettingsRuntime implements CSSSettingsPlugin {
  readonly app: App;
  readonly settingsTab = new PanelHub();
  settingsManager!: CSSSettingsManager;
  settingsList: ParsedCSSSettings[] = [];
  errorList: ErrorList = [];
  commandList: Command[] = [];
  lightEl!: HTMLElement;
  darkEl!: HTMLElement;

  private readonly host: StyleSettingsHost;
  private readonly eventRefs: EventRef[] = [];
  private parseTimer = 0;
  private startPromise: Promise<void> | null = null;
  private disposed = false;

  constructor(host: StyleSettingsHost) {
    this.host = host;
    this.app = host.app;
  }

  get isStarted(): boolean {
    return this.startPromise !== null;
  }

  /** 面板（弹窗 / 侧边栏视图）打开时登记，关闭时注销 */
  registerPanel(panel: StyleSettingsPanelLike): void {
    this.settingsTab.add(panel);
    panel.setSettings(this.settingsList, this.errorList);
  }

  unregisterPanel(panel: StyleSettingsPanelLike): void {
    this.settingsTab.remove(panel);
  }

  /** 首次调用完成初始化，后续调用复用同一个 Promise（不会重复解析/重复建 style 标签） */
  start(): Promise<void> {
    this.startPromise ??= this.doStart();
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    // 先把「可能要搬的数据」处理完，再读值：否则首次启动会按空值加 body class
    await this.host.beforeLoad?.();

    this.settingsManager = new CSSSettingsManager(this);
    await this.settingsManager.load();

    // 等读盘期间功能被停用：直接收摊，避免留下 style 标签和 body class
    if (this.disposed) {
      this.settingsManager.cleanup();
      return;
    }

    this.eventRefs.push(
      this.app.workspace.on("css-change", (data?: { source?: string }) => {
        // 自己下发的 css-change 不再触发重新解析，避免自激循环
        if (data?.source !== "style-settings") this.parseCSS();
      })
    );
    this.eventRefs.push(
      this.app.workspace.on("parse-style-settings" as never, () => this.parseCSS())
    );

    this.lightEl = document.body.createDiv("theme-light style-settings-ref");
    this.darkEl = document.body.createDiv("theme-dark style-settings-ref");

    // 社区主题用 `body.css-settings-manager` 判断是否接管变量，必须加上
    document.body.classList.add("css-settings-manager");

    this.parseCSS();

    this.app.workspace.onLayoutReady(() => {
      this.settingsTab.setSettings(this.settingsList, this.errorList);
    });
  }

  stop(): void {
    if (!this.startPromise) return;
    this.disposed = true;
    this.startPromise = null;

    window.clearTimeout(this.parseTimer);
    this.parseTimer = 0;

    for (const ref of this.eventRefs.splice(0)) this.app.workspace.offref(ref);

    for (const command of this.commandList) this.host.removeCommand(command.id);
    this.commandList = [];

    this.lightEl?.remove();
    this.darkEl?.remove();

    document.body.classList.remove("css-settings-manager");

    this.settingsManager?.cleanup();
    this.deactivateView();
  }

  getCSSVar(id: string): CSSVarValues {
    const light = getComputedStyle(this.lightEl).getPropertyValue(`--${id}`);
    const dark = getComputedStyle(this.darkEl).getPropertyValue(`--${id}`);
    const current = getComputedStyle(document.body).getPropertyValue(`--${id}`);
    return { light, dark, current };
  }

  // ---- 宿主契约（供 vendor 内部调用） ----

  async loadData(): Promise<Record<string, SettingValue> | null> {
    return this.host.readValues();
  }

  async saveData(data: Record<string, SettingValue>): Promise<void> {
    this.host.writeValues({ ...data });
  }

  addChild<T extends Component>(component: T): T {
    return this.host.addChild(component);
  }

  removeChild<T extends Component>(component: T): T {
    return this.host.removeChild(component);
  }

  // ---- 解析 ----

  /** 去抖后重新扫描所有样式表（主题/片段变化时会被触发） */
  parseCSS(): void {
    window.clearTimeout(this.parseTimer);
    this.parseTimer = window.setTimeout(() => this.parseCSSNow(), 100);
  }

  /** 打开面板前用：跳过 100ms 去抖立即重扫，避免弹窗首帧是「没有设置」 */
  async refreshNow(): Promise<void> {
    await this.start();
    window.clearTimeout(this.parseTimer);
    this.parseTimer = 0;
    if (!this.disposed) this.parseCSSNow();
  }

  private parseCSSNow(): void {
    this.settingsList = [];
    this.errorList = [];

    for (const command of this.commandList) this.host.removeCommand(command.id);
    this.commandList = [];

    this.settingsManager.removeClasses();

    const styleSheets = document.styleSheets;
    for (let i = 0, len = styleSheets.length; i < len; i++) {
      const sheet = styleSheets.item(i);
      if (!sheet) continue;
      this.parseCSSStyleSheet(sheet);
    }

    this.settingsTab.setSettings(this.settingsList, this.errorList);
    this.refreshViews();
    this.settingsManager.setConfig(this.settingsList);
    this.settingsManager.initClasses();
    this.registerSettingCommands();
  }

  /** 侧边栏视图不像弹窗那样登记在 PanelHub 里，按叶子逐个刷新 */
  private refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
      const view = leaf.view;
      if (view instanceof SettingsView) view.setSettings(this.settingsList, this.errorList);
    }
  }

  private rerenderViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
      const view = leaf.view;
      if (view instanceof SettingsView) view.rerender();
    }
  }

  private parseCSSStyleSheet(sheet: CSSStyleSheet): void {
    const text = sheet?.ownerNode?.textContent?.trim();
    if (!text) return;

    // settingRegExp 带 g 标志，是模块级共享状态；上一张表若中途抛错会留下 lastIndex，
    // 导致后面的样式表整体漏解析，这里显式归零
    settingRegExp.lastIndex = 0;

    let match = settingRegExp.exec(text);
    if (!match?.length) return;

    do {
      // 名字要取「当前这块」的 name：上游用的是整张样式表的第一个 name:，
      // 一个 CSS 文件里有多个 @settings 块时，报错会挂到别的主题名下
      const nameMatch = match[1].match(nameRegExp) ?? text.match(nameRegExp);
      if (!nameMatch) continue;
      const name = nameMatch[1].trim();

      try {
        const result = this.parseCSSSettings(match[1].trim(), name);
        if (result?.parsed) {
          const { parsed, warnings } = result;
          if (parsed.name && parsed.id && parsed.settings?.length) {
            this.settingsList.push(parsed);
            for (const warning of warnings) {
              this.errorList.push({
                name,
                error: `[${warning.code}] ${warning.message}`,
                severity: "warning",
              });
            }
          }
        }
      } catch (error) {
        this.errorList.push({ name, error: `${error}`, severity: "error" });
      }
    } while ((match = settingRegExp.exec(text)) !== null);
  }

  private parseCSSSettings(
    str: string,
    name: string
  ): { parsed: ParsedCSSSettings; warnings: ValidationWarning[] } | undefined {
    const indent = detectIndent(str);

    const settings = yaml.load(
      str.replace(/\t/g, indent.type === "space" ? indent.indent : "    "),
      { filename: name }
    ) as ParsedCSSSettings;

    if (!settings?.settings) return undefined;

    settings.settings = settings.settings.filter((setting) => setting);

    const validatedSettings: CSSSetting[] = [];
    const warnings: ValidationWarning[] = [];

    for (const setting of settings.settings) {
      const result = validateAndNormalizeSetting(setting);
      validatedSettings.push(result.setting);
      warnings.push(...result.warnings);
    }

    settings.settings = validatedSettings;
    return { parsed: settings, warnings };
  }

  private registerSettingCommands(): void {
    for (const section of this.settingsList) {
      for (const setting of section.settings) {
        if (setting.type === SettingType.CLASS_TOGGLE && (setting as ClassToggle).addCommand) {
          this.addClassToggleCommand(section, setting as ClassToggle);
        }
      }
    }
  }

  private addClassToggleCommand(section: ParsedCSSSettings, setting: ClassToggle): void {
    this.commandList.push(
      this.host.addCommand({
        id: `style-settings-class-toggle-${section.id}-${setting.id}`,
        name: `切换样式：${setting.title}`,
        callback: () => {
          const value = !(this.settingsManager.getSetting(section.id, setting.id) as boolean);
          this.settingsManager.setSetting(section.id, setting.id, value);
          this.settingsTab.rerender();
          this.rerenderViews();
        },
      })
    );
  }

  // ---- 侧边栏视图 ----

  async activateView(): Promise<void> {
    this.deactivateView();
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: viewType, active: true });
    const view = leaf.view;
    if (view instanceof SettingsView) view.setSettings(this.settingsList, this.errorList);
  }

  deactivateView(): void {
    this.app.workspace.detachLeavesOfType(viewType);
  }
}
