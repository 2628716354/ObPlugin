/**
 * GP复盘卡片状态：数据源 / 目标文件选择与即时保存。
 */
import { pickGpReviewNote } from "../../../features/gp-review/picker";
import type { AlpineScope, SettingsContext } from "./types";

export interface GpReviewState {
  gpReviewDataSource: string;
  gpReviewTarget: string;
  pickGpReviewDataSource(): void;
  pickGpReviewTarget(): void;
}

const UNSET = "未选择";

export function createGpReviewState(ctx: SettingsContext): GpReviewState {
  const plugin = ctx.plugin;
  const label = (path: string): string => path.trim() || UNSET;

  const state: GpReviewState = {
    gpReviewDataSource: label(plugin.settings.gpReview.dataSourcePath),
    gpReviewTarget: label(plugin.settings.gpReview.targetPath),

    pickGpReviewDataSource(this: GpReviewState & AlpineScope): void {
      pickGpReviewNote(plugin.app, "GP复盘数据源", (file) => {
        plugin.settings.gpReview.dataSourcePath = file.path;
        this.gpReviewDataSource = file.path;
        void plugin.saveSettings();
      });
    },

    pickGpReviewTarget(this: GpReviewState & AlpineScope): void {
      pickGpReviewNote(plugin.app, "GP复盘目标文件", (file) => {
        plugin.settings.gpReview.targetPath = file.path;
        this.gpReviewTarget = file.path;
        void plugin.saveSettings();
      });
    },
  };
  return state;
}
