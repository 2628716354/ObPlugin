/**
 * 把各分片拼成 Alpine 组件状态。
 *
 * 这里只放**跨分片的装配**（初始化监听、拖拽排序、首次刷新运行时），
 * 具体字段与动作按卡片分在 `update` / `export` / `llm` / `runtime` / `features`。
 */
import { SortableList } from "../../ui/sortable-list";
import { attachmentFolderLabel } from "../../../features/zip-import";
import { createAnyToMdState, type AnyToMdState } from "./any-to-md";
import { createCleanImagesState, type CleanImagesState } from "./clean-images";
import { createExportState, type ExportState } from "./export";
import { createFavoritesState, type FavoritesState } from "./favorites";
import { createGpReviewState, type GpReviewState } from "./gp-review";
import { createFeatureState, type FeatureState } from "./features";
import { createFloatingTocState, type FloatingTocState } from "./floating-toc";
import { createHoverEditorState, type HoverEditorState } from "./hover-editor";
import { createLlmState, type LlmState } from "./llm";
import { createRuntimeState, type RuntimeState } from "./runtime";
import { createTablePlusState, type TablePlusState } from "./table-plus";
import { createTabsState, type TabsState } from "./tabs";
import { createUpdateState, type UpdateState } from "./update";
import type { AlpineScope, SettingsContext } from "./types";

/** 设置面板的完整 Alpine 状态（模板里 `x-data="obpluginSettings"`） */
export type SettingsState = AlpineScope &
  UpdateState &
  ExportState &
  LlmState &
  RuntimeState &
  AnyToMdState &
  TablePlusState &
  CleanImagesState &
  FloatingTocState &
  HoverEditorState &
  TabsState &
  FavoritesState &
  FeatureState &
  GpReviewState & {
    init(): void;
  };

export function createSettingsState(ctx: SettingsContext): SettingsState {
  const plugin = ctx.plugin;

  return {
    ...createUpdateState(ctx),
    ...createExportState(ctx),
    ...createLlmState(ctx),
    ...createRuntimeState(ctx),
    ...createAnyToMdState(ctx),
    ...createTablePlusState(ctx),
    ...createCleanImagesState(ctx),
    ...createFloatingTocState(ctx),
    ...createHoverEditorState(ctx),
    ...createTabsState(ctx),
    ...createFavoritesState(ctx),
    ...createFeatureState(ctx),
    ...createGpReviewState(ctx),

    init(this: SettingsState): void {
      // x-model 改动后写回插件设置
      this.$watch?.("autoCheck", (value: boolean) => {
        plugin.settings.autoCheckUpdates = value;
        void plugin.saveSettings();
      });
      // 左侧图标导航：纯界面偏好，但用户要求长期保留，所以写进设置
      this.$watch?.("railNav", (value: boolean) => {
        plugin.settings.railNav = value;
        void plugin.saveSettings();
      });
      // x-ref / x-for 在这一帧才就绪；事件委托在容器上，之后行怎么重建都不用重绑
      this.$nextTick?.(() => {
        const list = this.$refs?.featureList;
        if (!list) return;
        new SortableList(list, {
          handleSelector: ".obplugin-feature-drag",
          onReorder: (keys) => this.onFeatureReorder(keys),
        });
      });
      this.refreshRuntimes();
      this.refreshConverters();
      // 分片里的异步状态要写回合并后的 Alpine 对象，不能改分片自己的副本
      void attachmentFolderLabel(plugin.app).then((label) => {
        this.zipImportAttachmentFolder = label;
      });
    },
  };
}

export type { AlpineScope, SettingsContext } from "./types";
