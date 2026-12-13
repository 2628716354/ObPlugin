/**
 * 功能模块契约。
 *
 * 每个功能（如导出、Wiki）在自己的目录下导出一个 FeatureModule：
 * 注册命令/视图，并提供设置面板卡片。`main.ts` 只负责遍历注册，
 * 设置模板只负责拼接卡片，新增功能无需再改入口文件。
 */
import type {
  App,
  Command,
  Component,
  MarkdownPostProcessor,
  PluginManifest,
  View,
  WorkspaceLeaf,
} from "obsidian";
import type { Extension } from "@codemirror/state";
import type { FileMenuContribution } from "./host/menu";
import type { HostScope } from "./host/scope";
import type { ObPluginSettings } from "./settings/config";

/** 功能模块能使用的插件能力（由 main 的插件实例实现） */
export interface FeatureHost {
  app: App;
  manifest: PluginManifest;
  settings: ObPluginSettings;
  /**
   * 生命周期作用域：`workspace.on` / `document.addEventListener` / 定时器一律挂这里，
   * 停用功能或卸载插件时自动回收。不要自己挂裸监听再手写 `off` —— 忘了就是重复菜单项那类 bug。
   */
  scope: HostScope;
  saveSettings(): Promise<void>;
  addCommand(command: Command): Command;
  removeCommand(commandId: string): void;
  addRibbonIcon(icon: string, title: string, callback: (event: MouseEvent) => unknown): HTMLElement;
  /** 注册一条右键菜单项。走能力登记表，因此会出现在卡片齿轮的能力清单里（可隐藏 / 改名 / 换图标），
   * 标题与图标按打开菜单那一刻的偏好解析。
   */
  addMenuItem(contribution: FileMenuContribution): void;
  /**
   * 注册 Markdown 阅读视图后处理器。
   * Obsidian 没有提供反注册 API：功能停用时宿主会释放 scope，
   * 回调应先检查 `host.scope.disposed` 并立即返回（残留的只是一个空转函数）。
   */
  registerMarkdownPostProcessor(processor: MarkdownPostProcessor): void;
  /**
   * 注册 CodeMirror 编辑器扩展（实时预览 / 源码视图）。
   * Obsidian 同样没有反注册 API：功能停用时扩展仍挂在编辑器上，
   * 回调里必须检查 `host.scope.disposed` 并自行清掉已加的 DOM 效果。
   */
  registerEditorExtension(extension: Extension): void;
  registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
  /** 挂载子组件（随插件卸载自动 dispose）；样式设置面板需要托管标记块组件 */
  addChild<T extends Component>(component: T): T;
  removeChild<T extends Component>(component: T): T;
}

/** 只读写设置的宿主：设置面板里的弹窗用它，不必为了传参硬凑一个完整 FeatureHost */
export type SettingsHost = Pick<FeatureHost, "settings" | "saveSettings">;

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
