/**
 * 「样式设置」功能入口。
 *
 * 兼容社区公开的 CSS `@settings` 约定：扫描 Obsidian 已加载的样式，
 * 让用户在一个面板里调整主题 / 片段暴露的 CSS 变量与 body class。
 * 实现按公开协议自行编写，不依赖原 Style Settings 插件源码。
 */
import { Notice } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { StyleSettingsController } from "./controller";
import { styleSettingsCard } from "./settings-card";
import { StyleSettingsModal } from "./ui/style-settings-modal";

let controller: StyleSettingsController | null = null;

/** 设置卡片按钮与命令共用的入口 */
export function openStyleSettings(): void {
  if (!controller) {
    new Notice("样式设置功能未启用，请先在功能管理中打开", 3000);
    return;
  }
  new StyleSettingsModal(controller.plugin.app, controller).open();
}

function register(plugin: FeatureHost): FeatureRegistration {
  controller = new StyleSettingsController(plugin);
  controller.start();
  const command = plugin.addCommand({
    id: "open-style-settings",
    name: "打开样式设置",
    callback: openStyleSettings,
  });

  return {
    dispose: () => {
      plugin.removeCommand(command.id);
      controller?.dispose();
      controller = null;
    },
  };
}

export const styleSettingsFeature: FeatureModule = {
  id: "style-settings",
  name: "样式设置",
  register,
  settingsCard: styleSettingsCard,
};
