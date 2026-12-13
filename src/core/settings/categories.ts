/**
 * 设置面板的功能分类。
 *
 * 功能越来越多，卡片全部平铺会拉得很长；这里给每个功能归一个类别，
 * 设置面板按类别分成几个标签页，每页只显示该类卡片。
 * 新增功能时在 FEATURE_CATEGORY 里补一行即可；没登记的默认落到「文件与系统」。
 */

export interface FeatureCategory {
  id: string;
  name: string;
}

/** 标签页顺序 */
export const FEATURE_CATEGORIES: FeatureCategory[] = [
  { id: "writing", name: "写作与阅读" },
  { id: "content", name: "导出与转换" },
  { id: "appearance", name: "外观" },
  { id: "system", name: "文件与系统" },
];

/**
 * 「收藏」页：不是一个真实分类（没有功能归到这里），模板固定生成这一个标签页；
 * 收藏的卡片由 card-placement.ts 从原分类页整块移进来，取消收藏再移回去。
 */
export const FAVORITES_CATEGORY: FeatureCategory = { id: "favorites", name: "收藏" };

/** 功能 id → 分类 id */
const FEATURE_CATEGORY: Record<string, string> = {
  wiki: "writing",
  "hover-editor": "writing",
  "floating-toc": "writing",
  export: "content",
  "any-to-md": "content",
  "table-plus": "content",
  "style-settings": "appearance",
  "file-ops": "system",
  "clean-images": "system",
  "trash-explorer": "system",
  "vault-switch": "system",
};

/** 未登记功能的兜底分类 */
export const DEFAULT_CATEGORY = "system";

export function categoryOf(featureId: string): string {
  return FEATURE_CATEGORY[featureId] ?? DEFAULT_CATEGORY;
}
