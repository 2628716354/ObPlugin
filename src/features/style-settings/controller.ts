/**
 * 样式设置运行时：扫描已加载 CSS 里的 @settings → 解析 → 把用户值应用到页面。
 *
 * 只做 DOM / Obsidian 接线与生命周期；解析、校验、应用计划都在 logic/ 里。
 * 停用功能时彻底撤销 class、内联变量与命令，避免留下幽灵样式。
 */
import { moment, type Command, type Workspace } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { buildStyleApplyPlan } from "./logic/apply";
import { parseStyleSettingsSources } from "./logic/parse";
import type {
  ParsedStyleSettings,
  StyleParseWarning,
  StyleSettingValues,
} from "./logic/types";
import {
  dropConfigValues,
  mergeImportedValues,
  normalizeStyleSettingValues,
  settingKey,
} from "./logic/values";

const STYLE_ELEMENT_ID = "obplugin-style-settings";
const CSS_CHANGE_EVENT = "css-change";
const PARSE_EVENT = "parse-style-settings";

export class StyleSettingsController {
  configs: ParsedStyleSettings[] = [];
  warnings: StyleParseWarning[] = [];
  private styleEl: HTMLStyleElement | null = null;
  private appliedVariables = new Set<string>();
  private appliedClasses: string[] = [];
  private timer: number | null = null;
  private commands: Command[] = [];
  private cssHandler: ((data: { source?: string }) => void) | null = null;
  private parseHandler: (() => void) | null = null;
  private disposed = false;

  constructor(readonly plugin: FeatureHost) {}

  get values(): StyleSettingValues {
    return this.plugin.settings.styleSettings.values;
  }

  /** Obsidian 当前语言 → 片段里使用的本地化键 */
  language(): string {
    const locale = moment.locale().replace("_", "-").toLowerCase();
    if (locale.startsWith("zh")) return locale === "zh-tw" ? "zh-TW" : "zh";
    return locale;
  }

  start(): void {
    document.body.classList.add("css-settings-manager");
    this.ensureStyleEl();

    // 两个插件同时写同名变量会互相覆盖，提前提示用户二选一
    const standalone = (this.plugin.app as unknown as { plugins?: { plugins?: Record<string, unknown> } })
      .plugins?.plugins?.["obsidian-style-settings"];
    if (standalone) {
      console.warn("[obplugin] 检测到独立 Style Settings 插件同时启用，样式变量可能互相覆盖");
    }

    const workspace = this.plugin.app.workspace as Workspace & {
      on(name: string, callback: (...args: never[]) => void): string;
      off(name: string, callback: (...args: never[]) => void): void;
    };
    this.cssHandler = (data) => {
      // 自己写 <style> 不应该触发再次解析
      if (data?.source === "obplugin") return;
      this.scheduleRefresh();
    };
    this.parseHandler = () => this.scheduleRefresh();
    workspace.on(CSS_CHANGE_EVENT, this.cssHandler as (...args: never[]) => void);
    workspace.on(PARSE_EVENT, this.parseHandler as (...args: never[]) => void);

    // 启动时主题 / 片段样式可能还没注入，布局就绪后再扫一次
    this.plugin.app.workspace.onLayoutReady(() => this.refresh());
    this.refresh();
  }

  /** CSS 变化（片段启停 / 主题切换 / 其它插件调用 parse-style-settings）后合并解析 */
  refresh(): void {
    if (this.disposed) return;
    const sources: { css: string; name: string }[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      const node = sheet.ownerNode;
      if (!(node instanceof HTMLStyleElement)) continue;
      const css = node.textContent ?? "";
      if (!css.includes("@settings")) continue;
      sources.push({ css, name: node.id || node.getAttribute("data-source") || `CSS ${sources.length + 1}` });
    }

    const parsed = parseStyleSettingsSources(sources);
    this.configs = parsed.configs;
    this.warnings = parsed.warnings;

    // CSS 尚未加载时 configs 为空，此时不能把已有值当作「失效值」清掉
    if (this.configs.length > 0) {
      this.plugin.settings.styleSettings.values = normalizeStyleSettingValues(
        this.values,
        this.configs,
      );
    }
    this.apply();
    this.syncToggleCommands();
  }

  scheduleRefresh(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.refresh();
    }, 150);
  }

  /** 重新计算并应用样式；保存值后调用，不重新扫描 CSS */
  apply(): void {
    if (this.disposed) return;
    this.ensureStyleEl();
    const plan = buildStyleApplyPlan(this.configs, this.values);

    for (const className of this.appliedClasses) {
      if (!plan.classes.includes(className)) document.body.classList.remove(className);
    }
    for (const className of plan.classes) document.body.classList.add(className);
    this.appliedClasses = plan.classes;

    for (const name of this.appliedVariables) {
      if (!(name in plan.variables)) document.body.style.removeProperty(`--${name}`);
    }
    for (const [name, value] of Object.entries(plan.variables)) {
      document.body.style.setProperty(`--${name}`, value);
    }
    this.appliedVariables = new Set(Object.keys(plan.variables));

    const blocks: string[] = [];
    for (const theme of ["light", "dark"] as const) {
      const entries = Object.entries(plan.themed[theme]);
      if (entries.length === 0) continue;
      blocks.push(
        `body.theme-${theme}.css-settings-manager {\n${entries
          .map(([name, value]) => `  --${name}: ${value};`)
          .join("\n")}\n}`,
      );
    }
    if (this.styleEl) this.styleEl.textContent = blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
  }

  async setValue(key: string, value: string | number | boolean): Promise<void> {
    this.plugin.settings.styleSettings.values[key] = value;
    await this.plugin.saveSettings();
    this.apply();
  }

  async resetConfig(configId: string): Promise<void> {
    this.plugin.settings.styleSettings.values = dropConfigValues(this.values, configId);
    await this.plugin.saveSettings();
    this.apply();
  }

  async resetAll(): Promise<void> {
    this.plugin.settings.styleSettings.values = {};
    await this.plugin.saveSettings();
    this.apply();
  }

  async importValues(imported: unknown): Promise<void> {
    this.plugin.settings.styleSettings.values = mergeImportedValues(
      this.values,
      imported,
      this.configs,
    );
    await this.plugin.saveSettings();
    this.apply();
  }

  toggleClassCommand(configId: string, settingId: string): void {
    const key = settingKey(configId, settingId);
    const current = this.values[key] === true;
    void this.setValue(key, !current);
  }

  private ensureStyleEl(): void {
    if (this.styleEl?.isConnected) return;
    const existing = document.getElementById(STYLE_ELEMENT_ID);
    if (existing instanceof HTMLStyleElement) {
      this.styleEl = existing;
      return;
    }
    const style = document.createElement("style");
    style.id = STYLE_ELEMENT_ID;
    style.setAttribute("data-source", "obplugin");
    document.head.appendChild(style);
    this.styleEl = style;
  }

  /** addCommand 的 class-toggle 需要命令面板 / 快捷键入口；CSS 变化后重建 */
  private syncToggleCommands(): void {
    for (const command of this.commands) this.plugin.removeCommand(command.id);
    this.commands = [];
    for (const config of this.configs) {
      for (const def of config.settings) {
        if (def.type !== "class-toggle" || !def.addCommand) continue;
        const id = `style-settings-toggle-${config.id}-${def.id}`;
        this.commands.push(
          this.plugin.addCommand({
            id,
            name: `样式设置：切换 ${def.title}`,
            callback: () => this.toggleClassCommand(config.id, def.id),
          }),
        );
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;

    const workspace = this.plugin.app.workspace as Workspace & {
      off(name: string, callback: (...args: never[]) => void): void;
    };
    if (this.cssHandler) workspace.off(CSS_CHANGE_EVENT, this.cssHandler as (...args: never[]) => void);
    if (this.parseHandler) workspace.off(PARSE_EVENT, this.parseHandler as (...args: never[]) => void);
    this.cssHandler = null;
    this.parseHandler = null;

    for (const command of this.commands) this.plugin.removeCommand(command.id);
    this.commands = [];
    for (const className of this.appliedClasses) document.body.classList.remove(className);
    this.appliedClasses = [];
    for (const name of this.appliedVariables) document.body.style.removeProperty(`--${name}`);
    this.appliedVariables.clear();
    document.body.classList.remove("css-settings-manager");
    this.styleEl?.remove();
    this.styleEl = null;
  }
}
