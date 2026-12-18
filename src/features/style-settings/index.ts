/**
 * 「样式设置」功能入口。
 *
 * 全自研实现：扫描 Obsidian 已加载样式里的 `@settings` 注释块，把主题 / 片段暴露的
 * CSS 变量与 body class 渲染成左侧配置项、右侧实时预览的面板，改动实时写入
 * `#css-settings-manager` 这一个 style 标签并派发 `css-change`。
 *
 * 解析/校验/CSS 下发在 core/，界面在 ui/；这里只负责生命周期接管、把设置值存进
 * ObPlugin 的 data.json、以及入口（卡片按钮 / 命令）。
 */

import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import type { SettingValue } from "./core/types";
import { SCHEME_DIR_NAME, SchemeFileStore } from "./core/scheme-files";
import { StyleSettingsView, viewType } from "./ui/view";
import { StyleSettingsRuntime, type StyleSettingsHost } from "./runtime";
import { StyleSettingsModal } from "./ui/style-settings-modal";
import { styleSettingsCard } from "./settings-card";

import { Notice } from "../../core/ui/notice";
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
    "检测到独立的 Style Settings 插件也在启用状态：两者会同时改写同一批 CSS 变量与 body class，建议只保留一个。",
    8000
  );
}

/**
 * 首次启用时把独立 Style Settings 插件的值搬过来。
 *
 * 两边都用 `section@@setting` 的键，直接复制即可。不搬的话会出现很反直觉的现象：
 * 本功能启动时 `removeClasses()` 会先把主题相关的 body class 全摘掉、再按「我们这边
 * 保存的值」重加，而我们这边是空的 —— 用户在旧插件里调过的外观（文件夹颜色之类）
 * 就会被默默重置回主题默认值。
 */
async function importStandaloneValues(plugin: FeatureHost): Promise<void> {
  const state = plugin.settings.styleSettings;
  if (state.migratedFromStandalone) return;
  if (Object.keys(state.values).length > 0) {
    state.migratedFromStandalone = true;
    return;
  }

  const adapter = plugin.app.vault.adapter;
  const path = `${plugin.app.vault.configDir}/plugins/obsidian-style-settings/data.json`;
  try {
    if (!(await adapter.exists(path))) return;
    const raw = JSON.parse(await adapter.read(path)) as Record<string, unknown>;

    const values: Record<string, string | number | boolean> = {};
    for (const [key, item] of Object.entries(raw)) {
      if (!key.includes("@@")) continue;
      const valid =
        typeof item === "string" ||
        typeof item === "boolean" ||
        (typeof item === "number" && Number.isFinite(item));
      if (valid) values[key] = item as string | number | boolean;
    }

    const count = Object.keys(values).length;
    state.migratedFromStandalone = true;
    if (!count) {
      await plugin.saveSettings();
      return;
    }

    state.values = values;
    await plugin.saveSettings();
    new Notice(
      `已从独立 Style Settings 插件导入 ${count} 条外观设置，外观不会变；建议停用该插件只保留这里。`,
      10000
    );
  } catch (error) {
    console.warn("[obplugin] 导入独立 Style Settings 的设置值失败", error);
  }
}

/**
 * 把旧版存在 data.json 里的方案搬成独立文件（只做一次）。
 *
 * 原因是 data.json 是整文件覆盖，两台机器同步同一个 vault 时会互相抹掉方案；
 * 文件备份后把数组清空，后续只走 `style-schemes/` 目录。
 */
async function migrateSchemes(plugin: FeatureHost, store: SchemeFileStore): Promise<void> {
  const state = plugin.settings.styleSettings;
  const legacy = state.schemes ?? [];
  if (!legacy.length) return;

  const count = await store.migrate(legacy);
  if (!count) return;

  state.schemes = [];
  await plugin.saveSettings();
  new Notice(`已把 ${count} 套配色方案改为独立文件保存（跨设备同步更稳）`, 6000);
}

/** 设置卡片按钮与命令共用的入口 */
export async function openStyleSettings(): Promise<void> {
  const current = runtime;
  if (!current) {
    new Notice("样式设置功能未启用，请先在功能管理中打开", 3000);
    return;
  }

  try {
    // 启动阶段已经解析过一次；这里通常直接返回，不会阻塞打开弹窗
    await current.start();
  } catch (error) {
    console.error("[obplugin] 解析样式设置失败", error);
    new Notice("解析样式设置失败，详见控制台", 5000);
    return;
  }

  modal?.close();
  warnIfStandaloneEnabled(saveHost);
  modal = new StyleSettingsModal(current.app, current);
  modal.open();
  // 主题 / 片段可能在启动后才加载：真正需要重扫时放到弹窗出来之后再做
  window.setTimeout(() => void current.refreshIfNeeded(), 0);
}

function register(plugin: FeatureHost): FeatureRegistration {
  saveHost = plugin;

  const schemeFiles = new SchemeFileStore(
    plugin.app.vault.adapter,
    `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}/${SCHEME_DIR_NAME}`,
  );

  const host: StyleSettingsHost = {
    app: plugin.app,
    beforeLoad: async () => {
      await migrateSchemes(plugin, schemeFiles);
      await importStandaloneValues(plugin);
    },
    readValues: () => ({ ...plugin.settings.styleSettings.values }) as Record<string, SettingValue>,
    writeValues: (values) => {
      plugin.settings.styleSettings.values = values;
      scheduleSave();
    },
    schemeFiles,
    readGridColumns: () => plugin.settings.styleSettings.gridColumns,
    writeGridColumns: (columns) => {
      plugin.settings.styleSettings.gridColumns = columns;
      scheduleSave();
    },
    addCommand: (command) => plugin.addCommand(command),
    removeCommand: (commandId) => plugin.removeCommand(commandId),
    registerView: (type, viewCreator) => plugin.registerView(type, viewCreator),
    addChild: (component) => plugin.addChild(component),
    removeChild: (component) => plugin.removeChild(component),
  };

  const instance = new StyleSettingsRuntime(host);
  runtime = instance;

  host.registerView(viewType, (leaf) => new StyleSettingsView(leaf, instance));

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

  // 先搬旧插件的数据再启动（在 runtime 的 beforeLoad 里），启动失败也不阻塞命令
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
