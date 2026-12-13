/**
 * 设置面板的功能分类标签页状态。
 *
 * `rememberedTab` 是模块级变量：只在当前 Obsidian 会话内记住上次停留的标签页，
 * 不写进 data.json（这是纯界面偏好，不值得为它升 schema）。
 */
import { FEATURE_CATEGORIES } from "../categories";

export interface TabsState {
  /** 当前选中的分类 id */
  activeTab: string;
  selectTab(this: TabsState, id: string): void;
  /** 该分类是否是当前页（x-show / data-active 用） */
  isTab(this: TabsState, id: string): boolean;
}

let rememberedTab = FEATURE_CATEGORIES[0]?.id ?? "writing";

export function createTabsState(): TabsState {
  return {
    activeTab: rememberedTab,

    selectTab(this: TabsState, id: string): void {
      rememberedTab = id;
      this.activeTab = id;
    },

    isTab(this: TabsState, id: string): boolean {
      return this.activeTab === id;
    },
  };
}
