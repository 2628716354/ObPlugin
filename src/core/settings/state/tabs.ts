/**
 * 设置面板的功能分类导航状态。
 *
 * `rememberedTab` 是模块级变量：只在当前 Obsidian 会话内记住上次停留的标签页，
 * 不写进 data.json（这是纯界面偏好，不值得为它升 schema）；
 * 「左侧图标导航」是要长期保留的偏好，所以放在插件设置里（schema 35）。
 */
import { FEATURE_CATEGORIES } from "../categories";
import type { SettingsContext } from "./types";

export interface TabsState {
  /** 当前选中的分类 id */
  activeTab: string;
  /** 分类导航是否收成左侧一列图标（x-model 绑定，切换后由 init 里的 watch 落盘） */
  railNav: boolean;
  selectTab(this: TabsState, id: string): void;
  /** 该分类是否是当前页（x-show / data-active 用） */
  isTab(this: TabsState, id: string): boolean;
}

let rememberedTab = FEATURE_CATEGORIES[0]?.id ?? "writing";

export function createTabsState(ctx: SettingsContext): TabsState {
  return {
    activeTab: rememberedTab,
    railNav: ctx.plugin.settings.railNav,

    selectTab(this: TabsState, id: string): void {
      rememberedTab = id;
      this.activeTab = id;
    },

    isTab(this: TabsState, id: string): boolean {
      return this.activeTab === id;
    },
  };
}
