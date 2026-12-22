/**
 * 功能清单（齿轮浮层）：启停、拖拽排序、命令与功能区图标管理，以及功能自己的入口。
 */

import { CapabilityModal } from "../capability-modal";
import { placeFeatureCards } from "../card-placement";
import { normalizeFeatureOrder, orderFeatures } from "../config";
import type { FeatureItem } from "../template";
import { openStyleSettings } from "../../../features/style-settings";
import {
  openVaultSwitchPicker,
  vaultSwitchStatus,
} from "../../../features/vault-switch";
import {
  attachmentFolderLabel,
  openZipImportPicker as startZipImportPicker,
} from "../../../features/zip-import";
import type { AlpineScope, SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
export interface FeatureState {
  /** 齿轮浮层里的功能列表 */
  featureItems: FeatureItem[];
  /** 功能 id → 是否启用，供卡片 x-show 使用 */
  featureEnabled: Record<string, boolean>;
  /** 仓库快速切换的运行状态文案 */
  vaultSwitchStatus: string;
  /** 打开样式设置面板 */
  openStyleSettings(): void;
  /** 打开该功能的命令 / 功能区图标管理弹窗 */
  openCapabilities(featureId: string): void;
  /** 打开仓库选择器 */
  openVaultSwitchPicker(): void;
  /** 压缩包导入：当前 Obsidian 附件目录文案 */
  zipImportAttachmentFolder: string;
  /** 压缩包导入：打开文件选择器 */
  openZipImportPicker(): void;
  /** 重新读取 Obsidian 的附件目录（Alpine 必须用 this 赋值，否则改的是分片副本） */
  refreshZipImportAttachmentFolder(): Promise<void>;
  isFeatureOn(id: string): boolean;
  toggleFeature(id: string): Promise<void>;
  /** 齿轮菜单拖拽手柄上的空点击：阻止 label 误触开关 */
  noop(): void;
  /** 收起所有展开中的运行时动作浮层（点别处 / Esc / 窗口失焦都走它） */
  closeRuntimeMore(): void;
  /** 功能顺序被拖动后同步状态并落盘 */
  onFeatureReorder(keys: string[]): void;
}

export function createFeatureState(ctx: SettingsContext): FeatureState {
  const plugin = ctx.plugin;
  const features = ctx.features;

  // 功能清单直接从 FeatureModule 列表生成，新增功能无需改设置面板；顺序取用户保存值
  const featureItems: FeatureItem[] = orderFeatures(
    features,
    plugin.settings.featureOrder,
  ).map((feature) => ({
    id: feature.id,
    name: feature.name,
    enabled: plugin.isFeatureEnabled(feature.id),
    sortLabel: `拖拽排序 ${feature.name}`,
  }));
  const featureEnabled: Record<string, boolean> = {};
  for (const item of featureItems) featureEnabled[item.id] = item.enabled;

  const state: FeatureState = {
    featureItems,
    featureEnabled,
    vaultSwitchStatus: vaultSwitchStatus(),
    zipImportAttachmentFolder: "读取中…",

    openStyleSettings(): void {
      openStyleSettings();
    },

    /** 卡片标题旁齿轮：管理该功能的命令与功能区图标（隐藏 / 改名 / 换图标） */
    openCapabilities(this: FeatureState, featureId: string): void {
      const feature = features.find((item) => item.id === featureId);
      new CapabilityModal(plugin.app, plugin, featureId, feature?.name ?? featureId).open();
    },

    openVaultSwitchPicker(this: FeatureState): void {
      openVaultSwitchPicker();
      this.vaultSwitchStatus = vaultSwitchStatus();
    },

    openZipImportPicker(): void {
      void startZipImportPicker(plugin.app);
    },

    async refreshZipImportAttachmentFolder(this: FeatureState): Promise<void> {
      this.zipImportAttachmentFolder = await attachmentFolderLabel(plugin.app);
    },

    isFeatureOn(this: FeatureState, id: string): boolean {
      return Boolean(this.featureEnabled[id]);
    },

    /** 齿轮菜单里的开关：保存设置并立即注册/撤销功能 */
    async toggleFeature(this: FeatureState, id: string): Promise<void> {
      const item = this.featureItems.find((entry) => entry.id === id);
      if (!item) return;
      const next = !item.enabled;
      item.enabled = next;
      this.featureEnabled[id] = next;
      await plugin.setFeatureEnabled(id, next);
      if (id === "vault-switch") this.vaultSwitchStatus = vaultSwitchStatus();
      new Notice(next ? `已启用「${item.name}」` : `已停用「${item.name}」`, 3000);
    },

    /** 手柄点击落进 label 时不要连带切换开关 */
    noop(): void {},

    /**
     * 运行时行的动作浮层用原生 <details>，Alpine 这边只负责「点别处 / Esc / 窗口失焦」收起。
     * CSP 构建不支持任意表达式，所以统一走这个方法，不在模板里写 `$el.open = false`。
     */
    closeRuntimeMore(): void {
      document
        .querySelectorAll<HTMLDetailsElement>("details.obplugin-runtime-more[open]")
        .forEach((menu) => {
          menu.open = false;
        });
    },

    /** 拖拽结束：同步菜单顺序、即时重排设置卡片并写回设置 */
    onFeatureReorder(this: FeatureState & AlpineScope, keys: string[]): void {
      const order = normalizeFeatureOrder(keys);
      this.featureItems = orderFeatures(this.featureItems, order);
      plugin.settings.featureOrder = order;
      void plugin.saveSettings();

      // 卡片由各功能自己的 settingsCard() 提供，这里只按 id 调整所在分页与先后，
      // 不重建 DOM：Alpine 的 x-show / x-model 绑定与开关状态都原样保留。
      const root = this.$root;
      if (!root) return;
      const sequence = orderFeatures(features, order).map((feature) => feature.id);
      placeFeatureCards(root, sequence, plugin.settings.favoriteFeatures);
    },
  };

  return state;
}
