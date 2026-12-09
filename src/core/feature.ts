/**
 * 功能模块契约。
 *
 * 每个功能（如导出、Wiki）在自己的目录下导出一个 FeatureModule：
 * 注册命令/视图，并提供设置面板卡片。`main.ts` 只负责遍历注册，
 * 设置模板只负责拼接卡片，新增功能无需再改入口文件。
 */
import type { App, Command, Component, PluginManifest, View, WorkspaceLeaf } from "obsidian";
import type { ObPluginSettings } from "./settings/config";

/** 功能模块能使用的插件能力（由 main 的插件实例实现） */
export interface FeatureHost {
  app: App;
  manifest: PluginManifest;
  settings: ObPluginSettings;
  saveSettings(): Promise<void>;
  addCommand(command: Command): Command;
  removeCommand(commandId: string): void;
  addRibbonIcon(icon: string, title: string, callback: (event: MouseEvent) => unknown): HTMLElement;
  registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
  /** 挂载子组件（随插件卸载自动 dispose）；样式设置面板需要托管标记块组件 */
  addChild<T extends Component>(component: T): T;
  removeChild<T extends Component>(component: T): T;
}

/** 功能注册结果；停用功能时调用 dispose 撤销命令、图标与面板 */
export interface FeatureRegistration {
  dispose(): void;
}

export interface FeatureModule {
  /** 稳定标识，用于日志、设置与启停 */
  id: string;
  /** 展示名 */
  name: string;
  register(plugin: FeatureHost): FeatureRegistration;
  /** 设置面板中的卡片 HTML */
  settingsCard(): string;
}
