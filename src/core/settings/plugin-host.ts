/**
 * 设置面板 / 能力弹窗依赖的插件宿主契约。
 *
 * 这些模块原先直接 `import type ObPluginPlugin from "../../main"`，类型边从核心层反向指回
 * 入口 main.ts，与 main → settings / features 一起组成了一个 40+ 模块的静态导入大循环。
 * 这里只声明实际用到的成员，插件实例天然满足；新增能力时同步补进接口。
 */
import type { App, Plugin, PluginManifest } from "obsidian";
import type { CapabilityPref } from "../capabilities";
import type { CapabilityView } from "../capability-registry";
import type { ObPluginSettings, UpdateCheckResult } from "./config";

export interface SettingsPluginHost {
  app: App;
  manifest: PluginManifest;
  settings: ObPluginSettings;
  saveSettings(): Promise<void>;
  isFeatureEnabled(id: string): boolean;
  setFeatureEnabled(id: string, enabled: boolean): Promise<void>;
  listCapabilities(featureId: string): CapabilityView[];
  setCapability(featureId: string, key: string, pref: CapabilityPref | null): Promise<void>;
  resetCapabilities(featureId: string): Promise<void>;
  checkForUpdates(silent: boolean): Promise<UpdateCheckResult>;
}

/** 需要真正挂在 Obsidian 上的场景（如 `PluginSettingTab` 构造）用：保留 Plugin 成员 */
export type SettingsPlugin = Plugin & SettingsPluginHost;
