/**
 * 插件主入口：生命周期、功能注册、设置面板与更新检查。
 *
 * 具体功能按目录拆分在 features/ 下：
 * - features/export：DOCX / PDF / EPUB 导出
 * - features/wiki：LLM 对话、ACP 代理与 Wiki 维护
 * - features/style-settings：兼容 CSS @settings 的外观参数面板
 * - features/file-ops：系统剪贴板文件 ↔ Vault、Vault 文件拖出窗口
 * - features/any-to-md：Word / PPT / Excel / PDF 等转 Markdown（右键菜单，原生模块按需下载）
 * - features/clean-images：清理未引用的图片
 * - features/floating-toc：悬浮大纲
 * - features/trash-explorer：Obsidian 本地回收站（.trash）浏览与恢复
 * - features/vault-switch：桌面端仓库原地切换（隐藏/唤回窗口）
 * - features/zip-import：导入压缩包（Markdown 到根目录，附件到 Obsidian 指定附件目录）
 * - features/gp-review：GP复盘（数据源表格生成二级界面，目标 Markdown 三状态管理）
 * 新增功能只需实现 FeatureModule 并加入 features，无需改动这里的业务代码。
 */
import { Plugin } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "./core/feature";
import { FeatureScope } from "./core/host/scope";
import { contributeFileMenuItem } from "./core/host/menu";
import { CapabilityRegistry, type CapabilityView } from "./core/capability-registry";
import { normalizeCapabilityPref, type CapabilityPref } from "./core/capabilities";
import {
  ObPluginSettingTab,
  type ObPluginSettings,
  type UpdateCheckResult,
  compareVersion,
  fetchLatestVersion,
  isZeroLineMigration,
  isFeatureEnabled as featureEnabled,
  normalizeSettings,
} from "./core/settings";
import { exportFeature } from "./features/export";
import { wikiFeature } from "./features/wiki";
import { styleSettingsFeature } from "./features/style-settings";
import { vaultSwitchFeature } from "./features/vault-switch";
import { fileOpsFeature } from "./features/file-ops";
import { anyToMdFeature } from "./features/any-to-md";
import { tablePlusFeature } from "./features/table-plus";
import { cleanImagesFeature } from "./features/clean-images";
import { floatingTocFeature } from "./features/floating-toc";
import { hoverEditorFeature } from "./features/hover-editor";
import { trashExplorerFeature } from "./features/trash-explorer";
import { zipImportFeature } from "./features/zip-import";
import { gpReviewFeature } from "./features/gp-review";
import { errorMessage } from "./core/errors";

import { Notice } from "./core/ui/notice";
export default class ObPluginPlugin extends Plugin {
  // 用 normalizeSettings(null) 生成初始值，避免与 DEFAULT_SETTINGS 共享嵌套对象引用
  settings: ObPluginSettings = normalizeSettings(null);
  /** 按顺序注册的功能模块 */
  private readonly features: FeatureModule[] = [
    exportFeature,
    wikiFeature,
    styleSettingsFeature,
    fileOpsFeature,
    anyToMdFeature,
    tablePlusFeature,
    cleanImagesFeature,
    floatingTocFeature,
    hoverEditorFeature,
    trashExplorerFeature,
    vaultSwitchFeature,
    zipImportFeature,
    gpReviewFeature,
  ];
  /** 已注册功能的清理句柄，停用功能时撤销命令、图标与面板 */
  private readonly registrations = new Map<string, FeatureRegistration>();
  /** 每个功能一份生命周期作用域：功能挂的监听与定时器都在这里统一回收 */
  private readonly scopes = new Map<string, FeatureScope>();
  /**
   * 功能注册的命令 / 功能区图标登记表：按设置决定挂不挂、叫什么、用哪个图标。
   * 设置面板里每张卡片标题旁的齿轮就是它的入口。
   */
  private readonly capabilities = new CapabilityRegistry(
    {
      addCommand: (command) => this.addCommand(command),
      removeCommand: (commandId) => this.removeCommand(commandId),
      addRibbonIcon: (icon, title, callback) => this.addRibbonIcon(icon, title, callback),
      // 菜单监听挂功能作用域，随功能停用 / 卸载自动回收
      addMenuItem: (featureId, contribution) => {
        const scope = this.scopes.get(featureId);
        if (!scope) return () => undefined;
        contributeFileMenuItem(scope, contribution);
        return () => undefined;
      },
    },
    () => this.settings.capabilities,
  );

  async onload(): Promise<void> {
    await this.loadSettings();

    for (const feature of this.features) {
      if (featureEnabled(this.settings, feature.id)) this.registerFeature(feature);
    }

    // 设置面板：版本信息 + 检查更新 + 各功能卡片
    this.addSettingTab(new ObPluginSettingTab(this.app, this, this.features));
    if (this.settings.autoCheckUpdates) {
      // 启动时最多每 6 小时检查一次，避免频繁请求触发接口限流
      const due = Date.now() - (this.settings.lastCheckAt ?? 0) > 6 * 60 * 60 * 1000;
      if (due) this.app.workspace.onLayoutReady(() => void this.checkForUpdates(true));
    }
  }

  /**
   * 卸载时先撤掉各功能：功能里的监听都挂在 `FeatureScope` 上
   * （Obsidian 只自动回收 `registerEvent` 那一套），不主动 dispose 就会跨重载存活。
   */
  onunload(): void {
    for (const feature of this.features) this.unregisterFeature(feature);
  }

  /** 功能是否启用（不在停用列表里即为启用） */
  isFeatureEnabled(id: string): boolean {
    return featureEnabled(this.settings, id);
  }

  /** 启用/停用功能并立即生效，无需重载插件 */
  async setFeatureEnabled(id: string, enabled: boolean): Promise<void> {
    const feature = this.features.find((item) => item.id === id);
    if (!feature) return;

    const previous = this.settings.disabledFeatures;
    const disabled = new Set(previous);
    if (enabled) disabled.delete(id);
    else disabled.add(id);
    this.settings.disabledFeatures = [...disabled];

    // 先让运行时生效再落盘：注册失败或保存失败时回滚内存与注册，避免「磁盘已启用但功能没生效」
    try {
      if (enabled) this.registerFeature(feature);
      else this.unregisterFeature(feature);
      await this.saveSettings();
    } catch (error) {
      this.settings.disabledFeatures = previous;
      if (enabled) this.unregisterFeature(feature);
      else this.registerFeature(feature);
      throw error;
    }
  }

  private registerFeature(feature: FeatureModule): void {
    if (this.registrations.has(feature.id)) return;
    // 重新启用时先清掉上一轮登记，避免同一个命令 / 图标出现两行
    this.capabilities.clearFeature(feature.id);
    // 每个功能一份作用域：功能挂的监听、定时器都由它统一回收，功能不用自己记着 off
    const scope = new FeatureScope(this.app.workspace);
    this.scopes.set(feature.id, scope);
    this.registrations.set(feature.id, feature.register(this.createHost(feature.id, scope)));
  }

  private unregisterFeature(feature: FeatureModule): void {
    const registration = this.registrations.get(feature.id);
    if (!registration) return;
    registration.dispose();
    this.registrations.delete(feature.id);
    // 功能自己 dispose 时只能撤掉「注册那一刻」的元素；用户中途改过显隐的条目由登记表兜底
    this.capabilities.clearFeature(feature.id);
    // 功能没自己撤干净的监听，由作用域兜底
    this.scopes.get(feature.id)?.dispose();
    this.scopes.delete(feature.id);
  }

  /** 交给功能的宿主：命令 / 图标一律经登记表，其它能力直接转发插件 */
  private createHost(featureId: string, scope: FeatureScope): FeatureHost {
    const plugin = this;
    return {
      app: plugin.app,
      manifest: plugin.manifest,
      scope,
      // 用取值器而不是快照：loadSettings 之后设置对象会整体替换
      get settings() {
        return plugin.settings;
      },
      saveSettings: () => plugin.saveSettings(),
      addCommand: (command) => plugin.capabilities.addCommand(featureId, command),
      removeCommand: (commandId) => plugin.capabilities.removeCommand(featureId, commandId),
      addRibbonIcon: (icon, title, callback) =>
        plugin.capabilities.addRibbonIcon(featureId, icon, title, callback),
      addMenuItem: (contribution) => plugin.capabilities.addMenuItem(featureId, contribution),
      registerMarkdownPostProcessor: (processor) => plugin.registerMarkdownPostProcessor(processor),
      registerEditorExtension: (extension) => plugin.registerEditorExtension(extension),
      registerView: (type, viewCreator) => plugin.registerView(type, viewCreator),
      addChild: (component) => plugin.addChild(component),
      removeChild: (component) => plugin.removeChild(component),
    };
  }

  /** 设置面板齿轮用：某功能当前注册了哪些命令与功能区图标 */
  listCapabilities(featureId: string): CapabilityView[] {
    return this.capabilities.list(featureId);
  }

  /**
   * 保存一条能力的覆盖项并立即挂载 / 撤销。
   * `pref` 传 null 表示恢复默认（隐藏、名字、图标全部回到功能注册时的值）。
   */
  async setCapability(
    featureId: string,
    key: string,
    pref: CapabilityPref | null,
  ): Promise<void> {
    const entries = { ...(this.settings.capabilities[featureId] ?? {}) };
    const normalized = pref ? normalizeCapabilityPref(pref) : {};
    if (Object.keys(normalized).length > 0) entries[key] = normalized;
    else delete entries[key];

    const all = { ...this.settings.capabilities };
    if (Object.keys(entries).length > 0) all[featureId] = entries;
    else delete all[featureId];
    this.settings.capabilities = all;

    this.capabilities.apply(featureId, key);
    await this.saveSettings();
  }

  /** 恢复某个功能的全部默认命令与图标 */
  async resetCapabilities(featureId: string): Promise<void> {
    if (!this.settings.capabilities[featureId]) return;
    const all = { ...this.settings.capabilities };
    delete all[featureId];
    this.settings.capabilities = all;

    this.capabilities.reset(featureId);
    await this.saveSettings();
  }

  async loadSettings(): Promise<void> {
    // 深合并 + 旧结构迁移，保证 settings 永远是完整可用的当前结构
    this.settings = normalizeSettings(await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /**
   * 检查最新版本。
   * @param silent 为 true 时只在发现新版本时提示（启动自动检查用），面板主动检查传 false
   */
  async checkForUpdates(silent: boolean): Promise<UpdateCheckResult> {
    const currentVersion = this.manifest.version;
    try {
      const latest = await fetchLatestVersion();
      if (!latest) return { state: "error", message: "未获取到版本号" };

      if (compareVersion(latest, currentVersion) > 0 || isZeroLineMigration(currentVersion, latest)) {
        new Notice(`ObPlugin 发现新版本 ${latest}，可在设置面板中更新`, 8000);
        return { state: "update", latest };
      }
      if (!silent) new Notice(`已是最新版本（${currentVersion}）`);
      return { state: "latest", latest };
    } catch (error) {
      const message = errorMessage(error);
      if (!silent) new Notice(`检查更新失败：${message}`, 8000);
      return { state: "error", message };
    } finally {
      // 成功或失败都记录本次尝试，避免网络失败时每次启动都重跑 4 个请求
      this.settings.lastCheckAt = Date.now();
      try {
        await this.saveSettings();
      } catch (error) {
        console.warn("[obplugin] 保存检查时间失败", error);
      }
    }
  }
}
