/**
 * 插件主入口：生命周期、功能注册、设置面板与更新检查。
 *
 * 具体功能按目录拆分在 features/ 下：
 * - features/export：DOCX / PDF / EPUB 导出
 * - features/wiki：LLM 对话、ACP 代理与 Wiki 维护
 * - features/style-settings：兼容 CSS @settings 的外观参数面板
 * - features/vault-switch：桌面端仓库原地切换（隐藏/唤回窗口）
 * 新增功能只需实现 FeatureModule 并加入 FEATURES，无需改动这里的业务代码。
 */
import { Notice, Plugin } from "obsidian";
import type { FeatureModule, FeatureRegistration } from "./core/feature";
import {
  ObPluginSettingTab,
  type ObPluginSettings,
  type UpdateCheckResult,
  compareVersion,
  fetchLatestVersion,
  isFeatureEnabled as featureEnabled,
  normalizeSettings,
} from "./core/settings";
import { exportFeature } from "./features/export";
import { wikiFeature } from "./features/wiki";
import { styleSettingsFeature } from "./features/style-settings";
import { vaultSwitchFeature } from "./features/vault-switch";

export default class ObPluginPlugin extends Plugin {
  // 用 normalizeSettings(null) 生成初始值，避免与 DEFAULT_SETTINGS 共享嵌套对象引用
  settings: ObPluginSettings = normalizeSettings(null);
  /** 按顺序注册的功能模块 */
  private readonly features: FeatureModule[] = [
    exportFeature,
    wikiFeature,
    styleSettingsFeature,
    vaultSwitchFeature,
  ];
  /** 已注册功能的清理句柄，停用时撤销命令、图标与面板 */
  private readonly registrations = new Map<string, FeatureRegistration>();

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
    this.registrations.set(feature.id, feature.register(this));
  }

  private unregisterFeature(feature: FeatureModule): void {
    const registration = this.registrations.get(feature.id);
    if (!registration) return;
    registration.dispose();
    this.registrations.delete(feature.id);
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

      if (compareVersion(latest, currentVersion) > 0) {
        new Notice(`ObPlugin 发现新版本 ${latest}，可在设置面板中更新`, 8000);
        return { state: "update", latest };
      }
      if (!silent) new Notice(`已是最新版本（${currentVersion}）`);
      return { state: "latest", latest };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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
