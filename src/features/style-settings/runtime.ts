/**
 * 样式设置运行时（全自研）。
 *
 * 负责生命周期、CSS 扫描、命令与视图注册；解析/校验在 core/，界面在 ui/。
 * 与旧版唯一的外部契约不变：FeatureHost 提供读写设置、命令与视图能力。
 */
import type { App, Command, Component, WorkspaceLeaf, View } from "obsidian";
import { FeatureScope } from "../../core/host/scope";
import { StyleSettingsStore, type CssVarValues } from "./core/manager";
import { parseStyleSheet } from "./core/parse";
import { createSchemeId, sanitizeSettingValues, type StyleScheme } from "./core/schemes";
import type { SchemeFileStore } from "./core/scheme-files";

/** 只用到读写删三个方法；runtime 不关心底层是文件还是别的 */
export type SchemeFiles = Pick<SchemeFileStore, "list" | "write" | "remove">;
import { SettingType } from "./core/types";
import type {
  ClassToggle,
  SettingValue,
  SettingValues,
  StyleIssue,
  StyleSection,
} from "./core/types";
import { StyleSettingsView, viewType } from "./ui/view";
import type { StyleSettingsPanelLike, StyleSettingsRuntime as StyleSettingsRuntimeContract } from "./runtime-types";

/** 方案列表指纹：只在真的变化时重排面板，避免渲染循环 */
function schemesSignature(schemes: readonly StyleScheme[]): string {
  return JSON.stringify(
    schemes.map((scheme) => [scheme.id, scheme.name, scheme.createdAt, scheme.values]),
  );
}

export interface StyleSettingsHost {
  app: App;
  beforeLoad?(): Promise<void>;
  readValues(): SettingValues;
  writeValues(values: SettingValues): void;
  /** 用户保存的整体配色方案：一个方案一个文件（见 core/scheme-files.ts） */
  schemeFiles?: SchemeFiles;
  /** 「管理」栏的配置列数；缺省时按 1 列 */
  readGridColumns?(): number;
  writeGridColumns?(columns: number): void;
  addCommand(command: Command): Command;
  removeCommand(commandId: string): void;
  registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
  addChild<T extends Component>(component: T): T;
  removeChild<T extends Component>(component: T): T;
}

class PanelHub implements StyleSettingsPanelLike {
  private readonly panels = new Set<StyleSettingsPanelLike>();

  add(panel: StyleSettingsPanelLike): void {
    this.panels.add(panel);
  }

  remove(panel: StyleSettingsPanelLike): void {
    this.panels.delete(panel);
  }

  setSettings(sections: StyleSection[], issues: StyleIssue[]): void {
    for (const panel of [...this.panels]) panel.setSettings(sections, issues);
  }

  rerender(): void {
    for (const panel of [...this.panels]) panel.rerender();
  }
}

export class StyleSettingsRuntime implements StyleSettingsRuntimeContract {
  readonly app: App;
  readonly store: StyleSettingsStore;
  sections: StyleSection[] = [];
  issues: StyleIssue[] = [];
  /** 用户保存的整体配色方案（下拉里作为额外选项出现） */
  schemes: StyleScheme[] = [];
  /** 下方配置项排布列数（1~4，默认 1） */
  gridColumns = 1;
  private readonly panels = new PanelHub();
  private commandList: Command[] = [];
  private lightEl!: HTMLElement;
  private darkEl!: HTMLElement;
  /** 运行时自己的生命周期作用域：workspace 监听挂这里，stop() 一次释放 */
  private readonly scope: FeatureScope;
  private parseTimer = 0;
  private startPromise: Promise<void> | null = null;
  private disposed = false;
  /** 上次解析之后样式表是否又被改动过；没改动就不重扫（打开弹窗不再等一次全量解析） */
  private cssDirty = true;
  /** 每次解析 / 值变化都会失效：同一轮渲染里成百上千次 getCSSVar 只算一次 */
  private readonly cssVarCache = new Map<string, CssVarValues>();

  constructor(private readonly host: StyleSettingsHost) {
    this.app = host.app;
    this.scope = new FeatureScope(this.app.workspace);
    this.store = new StyleSettingsStore({
      getCSSVar: (id) => this.getCSSVar(id),
      writeValues: (values) => this.host.writeValues(values),
      onCssChanged: () => {
        this.cssVarCache.clear();
        this.app.workspace.trigger("css-change", { source: "style-settings" });
      },
    });
  }

  start(): Promise<void> {
    this.startPromise ??= this.doStart();
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    await this.host.beforeLoad?.();
    this.store.loadValues(this.host.readValues());
    this.gridColumns = Math.min(4, Math.max(1, this.host.readGridColumns?.() ?? 1));
    this.schemes = (await this.host.schemeFiles?.list()) ?? [];
    if (this.disposed) return;

    this.scope.onWorkspace("css-change", (data?: { source?: string }) => {
      if (data?.source === "style-settings") return;
      this.cssVarCache.clear();
      this.parseCSS();
    });
    this.scope.onWorkspace("parse-style-settings", () => {
      this.cssVarCache.clear();
      this.parseCSS();
    });

    this.lightEl = document.body.createDiv("theme-light style-settings-ref");
    this.darkEl = document.body.createDiv("theme-dark style-settings-ref");
    document.body.classList.add("css-settings-manager");

    this.parseCSSNow();
  }

  stop(): void {
    if (!this.startPromise) return;
    this.disposed = true;
    this.startPromise = null;
    window.clearTimeout(this.parseTimer);
    this.parseTimer = 0;

    this.scope.dispose();
    for (const command of this.commandList) this.host.removeCommand(command.id);
    this.commandList = [];

    this.lightEl?.remove();
    this.darkEl?.remove();
    this.cssVarCache.clear();
    document.body.classList.remove("css-settings-manager");
    this.store.cleanup();
    this.app.workspace.detachLeavesOfType(viewType);
  }

  getCSSVar(id: string): CssVarValues {
    const cached = this.cssVarCache.get(id);
    if (cached) return cached;
    const value = (element: HTMLElement): string =>
      element ? getComputedStyle(element).getPropertyValue(`--${id}`) : "";
    const resolved = {
      light: value(this.lightEl),
      dark: value(this.darkEl),
      current: value(document.body),
    };
    this.cssVarCache.set(id, resolved);
    return resolved;
  }

  registerPanel(panel: StyleSettingsPanelLike): void {
    this.panels.add(panel);
    panel.setSettings(this.sections, this.issues);
  }

  unregisterPanel(panel: StyleSettingsPanelLike): void {
    this.panels.remove(panel);
  }

  /** 去抖扫描所有已加载样式表 */
  parseCSS(): void {
    this.cssDirty = true;
    window.clearTimeout(this.parseTimer);
    this.parseTimer = window.setTimeout(() => this.parseCSSNow(), 100);
  }

  /**
   * 打开面板前调用：只在样式表真的变过（或还没解析过）时才重扫。
   *
   * 历史实现每次点「管理样式设置」都同步全量重扫 + 重注册命令 + 重写 style 标签，
   * 主题很大时光这一下就要几百毫秒，弹窗迟迟不出来。现在这条路径通常是空操作。
   */
  async refreshIfNeeded(): Promise<void> {
    await this.start();
    if (this.disposed) return;
    if (this.sections.length && !this.cssDirty) return;
    window.clearTimeout(this.parseTimer);
    this.parseTimer = 0;
    this.parseCSSNow();
  }

  private parseCSSNow(): void {
    this.cssDirty = false;
    this.cssVarCache.clear();
    this.sections = [];
    this.issues = [];
    for (const command of this.commandList) this.host.removeCommand(command.id);
    this.commandList = [];
    this.store.removeClasses();

    for (const sheet of Array.from(document.styleSheets)) {
      const text = sheet.ownerNode?.textContent?.trim();
      if (!text) continue;
      const result = parseStyleSheet(text);
      this.sections.push(...result.sections);
      for (const issue of result.errors) {
        this.issues.push({ name: issue.name, message: issue.error, severity: "error" });
      }
      for (const item of result.warnings) {
        this.issues.push({
          name: item.name,
          message: `[${item.warning.code}] ${item.warning.message}`,
          severity: "warning",
        });
      }
    }

    this.store.setSections(this.sections);
    this.panels.setSettings(this.sections, this.issues);
    this.refreshViews();
    this.registerSettingCommands();
  }

  private refreshViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
      if (leaf.view instanceof StyleSettingsView) leaf.view.setSettings(this.sections, this.issues);
    }
  }

  rerenderPanels(): void {
    this.panels.rerender();
    for (const leaf of this.app.workspace.getLeavesOfType(viewType)) {
      if (leaf.view instanceof StyleSettingsView) leaf.view.rerender();
    }
  }

  importValues(values: SettingValues): void {
    this.store.replaceAll(values);
    this.panels.setSettings(this.sections, this.issues);
    this.refreshViews();
  }

  getGridColumns(): number {
    return this.gridColumns;
  }

  /** 改列数：先落盘再重排所有面板（主弹窗与侧边栏同时生效） */
  setGridColumns(columns: number): void {
    const next = Math.min(4, Math.max(1, Math.round(columns)));
    if (!Number.isFinite(next) || next === this.gridColumns) return;
    this.gridColumns = next;
    this.host.writeGridColumns?.(next);
    this.rerenderPanels();
  }

  /**
   * 把当前整套设置存成一个命名方案。
   *
   * 快照是「全部值」而不是「改动项」：方案要能整体还原外观，缺项会被主题默认值
   * 覆盖，切来切去就会丢设置。空快照没有意义（等于全默认），返回 null 由 UI 提示。
   */
  async saveScheme(rawName: string): Promise<StyleScheme | null> {
    const values = { ...this.store.values };
    if (!Object.keys(values).length) return null;
    return this.createScheme(rawName, values);
  }

  /**
   * 用一份外部快照新建方案（AI 生成 / 别的机器导出的 JSON）。
   *
   * 与 `saveScheme` 的区别只是来源：这里不读当前 store，值由调用方给。名字去重、
   * id 生成、落盘与重排完全共用，避免两条路径行为不一致。
   */
  async createScheme(rawName: string, rawValues: SettingValues): Promise<StyleScheme | null> {
    const values = sanitizeSettingValues(rawValues);
    if (!Object.keys(values).length) return null;

    const base = rawName.trim().slice(0, 60) || "我的配色";
    const taken = new Set(this.schemes.map((scheme) => scheme.name));
    let name = base;
    let index = 2;
    while (taken.has(name)) {
      name = `${base} ${index}`;
      index += 1;
    }

    const scheme: StyleScheme = {
      id: createSchemeId(this.schemes),
      name,
      values,
      createdAt: Date.now(),
    };
    this.schemes = [...this.schemes, scheme];
    await this.persistScheme(scheme);
    this.rerenderPanels();
    return scheme;
  }

  /**
   * 修改已保存的方案（名字和整份 JSON 快照）。
   *
   * 方案落盘是「按 id 覆盖同一个文件」，所以 id 与 createdAt 都保持不变；重名自动
   * 加序号，避免两份文件用同一个显示名。若修改的正是当前生效的方案，编辑后要重新
   * 应用一次，否则弹窗里的改动看不到效果。
   */
  async updateScheme(
    id: string,
    rawName: string,
    values: SettingValues,
  ): Promise<StyleScheme | null> {
    const index = this.schemes.findIndex((scheme) => scheme.id === id);
    if (index < 0 || !Object.keys(values).length) return null;

    const previous = this.schemes[index];
    const base = rawName.trim().slice(0, 60) || previous.name;
    const taken = new Set(
      this.schemes.filter((scheme) => scheme.id !== id).map((scheme) => scheme.name),
    );
    let name = base;
    let suffix = 2;
    while (taken.has(name)) {
      name = `${base} ${suffix}`;
      suffix += 1;
    }

    const updated: StyleScheme = { ...previous, name, values: { ...values } };
    this.schemes = [
      ...this.schemes.slice(0, index),
      updated,
      ...this.schemes.slice(index + 1),
    ];
    await this.persistScheme(updated);
    return updated;
  }

  async deleteScheme(id: string): Promise<void> {
    const next = this.schemes.filter((scheme) => scheme.id !== id);
    if (next.length === this.schemes.length) return;
    this.schemes = next;
    await this.host.schemeFiles?.remove(id);
    this.rerenderPanels();
  }

  /**
   * 重新从磁盘读方案列表：另一台机器同步过来的方案不用重启就能看到。
   *
   * ⚠️ 列表没变化时**绝不能**调 `rerenderPanels()`：整体配色卡片每次面板渲染都会
   * 调本方法（见 palette-block），无条件重排会形成「渲染 → 重排 → 渲染」的循环，
   * v1.40.0 起用户实测的卡顿、控件闪烁、折叠失效就是它造成的。只有列表真的变了
   * （别的设备新增 / 改了方案）才重排一次，让主题「整体配色」下拉里的 🎨 项同步。
   */
  async reloadSchemes(): Promise<void> {
    const listed = await this.host.schemeFiles?.list();
    if (!listed) return;
    if (schemesSignature(listed) === schemesSignature(this.schemes)) return;
    this.schemes = listed;
    this.rerenderPanels();
  }

  /** 应用方案：整批覆盖设置值（等同导入一份配置），再让面板重新渲染以回显方案名 */
  applyScheme(id: string): boolean {
    const scheme = this.schemes.find((item) => item.id === id);
    if (!scheme) return false;
    this.store.replaceAll({ ...scheme.values });
    this.rerenderPanels();
    return true;
  }

  private async persistScheme(scheme: StyleScheme): Promise<void> {
    try {
      await this.host.schemeFiles?.write({
        ...scheme,
        values: { ...scheme.values },
      });
    } catch (error) {
      console.warn("[obplugin] 保存配色方案文件失败", error);
    }
  }

  private registerSettingCommands(): void {
    for (const section of this.sections) {
      for (const setting of section.settings) {
        if (setting.type !== SettingType.CLASS_TOGGLE) continue;
        const toggle = setting as ClassToggle;
        if (!toggle.addCommand) continue;
        this.commandList.push(
          this.host.addCommand({
            id: `style-settings-class-toggle-${section.id}-${setting.id}`,
            name: `切换样式：${toggle.title}`,
            callback: () => {
              const next = !(this.store.get(section.id, setting.id) as boolean);
              this.store.set(section.id, setting.id, next);
              this.rerenderPanels();
            },
          }),
        );
      }
    }
  }

  async activateView(): Promise<void> {
    this.app.workspace.detachLeavesOfType(viewType);
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: viewType, active: true });
    if (leaf.view instanceof StyleSettingsView) leaf.view.setSettings(this.sections, this.issues);
  }

  /** 供外部 API 兼容：读取/保存设置值 */
  loadData(): SettingValues {
    return this.store.values;
  }

  saveData(data: SettingValues): void {
    this.host.writeValues({ ...data });
  }
}

/** 保留旧签名中的 SettingValue 类型导出，避免入口处额外导入 */
export type { SettingValue };
