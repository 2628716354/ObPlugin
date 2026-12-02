/**
 * 功能模块契约。
 *
 * 每个功能（如导出、Wiki）在自己的目录下导出一个 FeatureModule：
 * 注册命令/视图，并提供设置面板卡片。`main.ts` 只负责遍历注册，
 * 设置模板只负责拼接卡片，新增功能无需再改入口文件。
 */
import type { App, Command, PluginManifest, View, WorkspaceLeaf } from "obsidian";
import type { ObPluginSettings } from "./settings/config";

/** 功能模块能使用的插件能力（由 main 的插件实例实现） */
export interface FeatureHost {
  app: App;
  manifest: PluginManifest;
  settings: ObPluginSettings;
  saveSettings(): Promise<void>;
  addCommand(command: Command): Command;
  addRibbonIcon(icon: string, title: string, callback: (event: MouseEvent) => unknown): HTMLElement;
  registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
}

export interface FeatureModule {
  /** 稳定标识，用于日志与调试 */
  id: string;
  /** 展示名 */
  name: string;
  register(plugin: FeatureHost): void;
  /** 设置面板中的卡片 HTML */
  settingsCard(): string;
}
