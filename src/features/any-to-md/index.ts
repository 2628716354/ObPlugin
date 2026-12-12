/**
 * 「AnyToMd」功能：把 Word / PPT / Excel / ODF / RTF / EPUB / CSV / PDF 转成 Markdown。
 *
 * 交互只有一处入口：在文件列表里右键受支持的文件 → 「AnyToMd：转换为 Markdown」，
 * 结果写到同目录同名 .md（不覆盖已有文件）。转换器（anydoc / docling）在设置面板里
 * 下载安装并单选，右键用当前选中的那个；没装时先提示去设置面板下载。
 *
 * 仅桌面端生效（转换器要么靠 Node 的 require 加载，要么要起子进程），移动端不注册菜单。
 */
import { Notice, TFile, type Menu, type TAbstractFile } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { getNodeRequire } from "../../core/node";
import { convertFile } from "./convert";
import { converterById, supportsPath } from "./converters";
import { converterStatus } from "./runtime";
import { anyToMdSettingsCard } from "./settings-card";

/** 右键菜单项标题 */
const MENU_TITLE = "AnyToMd：转换为 Markdown";

/**
 * 菜单里是否已经有本功能的项。
 * 插件热重载（更新 / 手动 reload）时旧实例的 `file-menu` 监听不会被清理，
 * 会和新实例叠加出多个重复项，所以加之前先按标题前缀去重一次。
 */
function hasMenuItem(menu: Menu): boolean {
  const items = (menu as unknown as { items?: { titleText?: string }[] }).items ?? [];
  return items.some((item) => (item.titleText ?? "").startsWith("AnyToMd："));
}

/** 打开本插件的设置面板（未公开接口，只用到打开 + 定位页签） */
function openPluginSettings(plugin: FeatureHost): void {
  const setting = (plugin.app as unknown as {
    setting?: { open?(): void; openTabById?(id: string): void };
  }).setting;
  try {
    setting?.open?.();
    setting?.openTabById?.(plugin.manifest.id);
  } catch (error) {
    console.warn("[obplugin] 打开设置面板失败", error);
  }
}

/** 右键菜单点击：先确认当前选中的转换器可用，再转换 */
function convertFromMenu(plugin: FeatureHost, file: TFile): void {
  const converter = converterById(plugin.settings.anyToMd?.converter);
  const status = converterStatus(plugin.app, plugin.manifest, converter.id);

  if (status.state === "unsupported") {
    new Notice(`${converter.name}：${status.detail}`, 6000);
    return;
  }
  if (status.state !== "installed") {
    new Notice(`AnyToMd 转换器（${converter.name}）尚未安装，请在设置里下载`, 6000);
    openPluginSettings(plugin);
    return;
  }
  void convertFile(plugin, file, converter);
}

function register(plugin: FeatureHost): FeatureRegistration {
  // 移动端没有 Node：不注册菜单，避免点开才发现不能用
  if (!getNodeRequire()) {
    return { dispose: () => undefined };
  }

  const handler = (menu: Menu, file: TAbstractFile): void => {
    // 设置里的启用开关关掉后，右键菜单即时不再出现（不用重挂监听）
    if (plugin.settings.anyToMd?.enabled === false) return;
    if (!(file instanceof TFile)) return;
    // 只给当前选中转换器支持的格式显示菜单项
    if (!supportsPath(converterById(plugin.settings.anyToMd?.converter), file.path)) return;
    if (hasMenuItem(menu)) return;
    menu.addItem((item) =>
      item
        .setTitle(MENU_TITLE)
        .setIcon("file-text")
        .onClick(() => convertFromMenu(plugin, file)),
    );
  };

  plugin.app.workspace.on("file-menu", handler);

  return {
    dispose: () => {
      // `off` 的回调签名是 `(...data: unknown[])`，带类型参数的 handler 需要放宽一次
      plugin.app.workspace.off("file-menu", handler as unknown as (...data: unknown[]) => unknown);
    },
  };
}

export const anyToMdFeature: FeatureModule = {
  id: "any-to-md",
  name: "AnyToMd",
  register,
  settingsCard: anyToMdSettingsCard,
};
