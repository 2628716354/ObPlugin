/**
 * 收藏页状态：星标开关与收藏顺序。
 *
 * 收藏顺序就是数组顺序（后收藏的排在后面）。点星标只改插件设置并通知面板
 * 移动卡片，卡片本身不重建，避免重复 id 与 Alpine 绑定失效。
 */

import type { SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
export interface FavoritesState {
  /** 收藏的功能 id，顺序即「收藏」页里的展示顺序 */
  favoriteIds: string[];
  isFavorite(this: FavoritesState, id: string): boolean;
  toggleFavorite(this: FavoritesState, id: string): void;
}

export function createFavoritesState(ctx: SettingsContext): FavoritesState {
  const plugin = ctx.plugin;
  const features = ctx.features;

  return {
    favoriteIds: [...plugin.settings.favoriteFeatures],

    isFavorite(this: FavoritesState, id: string): boolean {
      return this.favoriteIds.includes(id);
    },

    /** 星标：卡片会被移进 / 移出「收藏」页，用一条短提示告诉用户刚才发生了什么 */
    toggleFavorite(this: FavoritesState, id: string): void {
      const index = this.favoriteIds.indexOf(id);
      if (index >= 0) this.favoriteIds.splice(index, 1);
      else this.favoriteIds.push(id);
      plugin.settings.favoriteFeatures = [...this.favoriteIds];
      void plugin.saveSettings();
      ctx.onFavoritesChange?.([...this.favoriteIds]);

      const name = features.find((feature) => feature.id === id)?.name ?? id;
      new Notice(index >= 0 ? `已取消收藏「${name}」` : `已收藏「${name}」，可在「收藏」页查看`, 2500);
    },
  };
}
