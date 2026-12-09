/**
 * 「样式设置」功能入口。
 *
 * 完整复刻社区插件 obsidian-style-settings 的能力：扫描 Obsidian 已加载样式里的
 * `@settings` 注释块，把主题 / 片段暴露的 CSS 变量与 body class 渲染成一个面板，
 * 改动实时写入 `#css-settings-manager` 这一个 style 标签并派发 `css-change`。
 *
 * 解析、校验、渲染、导入导出全部在 vendor/ 下沿用上游实现；这里只负责：
 * 生命周期接管、把设置值存进 ObPlugin 的 data.json、以及入口（卡片按钮 / 命令）。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import type { SettingValue } from "./vendor/SettingsManager";
import { SettingsView, viewType } from "./vendor/settingsView/SettingsView";
import { StyleSettingsRuntime, type StyleSettingsHost } from "./runtime";
import { StyleSettingsModal } from "./ui/style-settings-modal";
import { styleSettingsCard } from "./settings-card";

let runtime: StyleSettingsRuntime | null = null;
let modal: StyleSettingsModal | null = null;
let saveTimer = 0;
let saveHost: FeatureHost | null = null;

/** 设置值落盘去抖：拖动滑块 / 输入文本时不会每次按键都写 data.json */
function scheduleSave(): void {
  const host = saveHost;
  if (!host) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    void host.saveSettings().catch((error) => {
      console.warn("[obplugin] 保存样式设置失败", error);
    });
  }, 400);
}

/** 独立的 Style Settings 插件同时启用时提醒用户，避免两边抢同一批 CSS 变量 */
function warnIfStandaloneEnabled(host: FeatureHost | null): void {
  if (!host) return;
  const plugins = (host.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins;
  if (!plugins?.enabledPlugins?.has("obsidian-style-settings")) return;
  new Notice(
    "检测到独立的 Style Settings 插件也在启用状态：两者会同时改写同一批 CSS 变量，建议只保留一个。",
    8000
  );
}

/** 设置卡片按钮与命令共用的入口 */
export async function openStyleSettings(): Promise<void> {
  const current = runtime;
  if (!current) {
    new Notice("样式设置功能未启用，请先在功能管理中打开", 3000);
    return;
  }

  try {
    // 立即重扫一次：主题 / 片段可能在启动后才加载，保证弹窗首帧就有数据
    await current.refreshNow();
  } catch (error) {
    console.error("[obplugin] 解析样式设置失败", error);
    new Notice("解析样式设置失败，详见控制台", 5000);
    return;
  }

  modal?.close();
  warnIfStandaloneEnabled(saveHost);
  modal = new StyleSettingsModal(current.app, current);
  modal.open();
}

function register(plugin: FeatureHost): FeatureRegistration {
  saveHost = plugin;

  const host: StyleSettingsHost = {
    app: plugin.app,
    readValues: () => ({ ...plugin.settings.styleSettings.values }) as Record<string, SettingValue>,
    writeValues: (values) => {
      plugin.settings.styleSettings.values = values;
      scheduleSave();
    },
    addCommand: (command) => plugin.addCommand(command),
    removeCommand: (commandId) => plugin.removeCommand(commandId),
    registerView: (type, creator) => plugin.registerView(type, creator),
    addChild: (component) => plugin.addChild(component),
    removeChild: (component) => plugin.removeChild(component),
  };

  const instance = new StyleSettingsRuntime(host);
  runtime = instance;

  host.registerView(viewType, (leaf) => new SettingsView(instance, leaf));

  const openCommand = plugin.addCommand({
    id: "open-style-settings",
    name: "打开样式设置",
    callback: () => void openStyleSettings(),
  });

  const viewCommand = plugin.addCommand({
    id: "open-style-settings-view",
    name: "在侧边栏打开样式设置",
    callback: () => {
      void instance.start().then(() => instance.activateView());
    },
  });

  void instance.start().catch((error) => {
    console.error("[obplugin] 样式设置初始化失败", error);
  });

  return {
    dispose: () => {
      window.clearTimeout(saveTimer);
      plugin.removeCommand(openCommand.id);
      plugin.removeCommand(viewCommand.id);
      modal?.close();
      modal = null;
      instance.stop();
      runtime = null;
      saveHost = null;
    },
  };
}

export const styleSettingsFeature: FeatureModule = {
  id: "style-settings",
  name: "样式设置",
  register,
  settingsCard: styleSettingsCard,
};
