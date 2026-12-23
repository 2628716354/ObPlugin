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
  /** 左侧图标导航用的内联 SVG 内容（`<svg>` 外壳与描边属性由模板统一给） */
  icon: string;
}

/** 标签页顺序 */
export const FEATURE_CATEGORIES: FeatureCategory[] = [
  {
    id: "writing",
    name: "写作与阅读",
    icon: `<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>`,
  },
  {
    id: "content",
    name: "导出与转换",
    icon: `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>`,
  },
  {
    id: "appearance",
    name: "外观",
    icon: `<circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path>`,
  },
  {
    id: "system",
    name: "文件与系统",
    icon: `<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>`,
  },
];

/**
 * 「收藏」页：不是一个真实分类（没有功能归到这里），模板固定生成这一个标签页；
 * 收藏的卡片由 card-placement.ts 从原分类页整块移进来，取消收藏再移回去。
 */
export const FAVORITES_CATEGORY: FeatureCategory = {
  id: "favorites",
  name: "收藏",
  icon: `<path d="M12 2.8l2.83 5.73 6.32.92-4.57 4.46 1.08 6.29L12 17.23l-5.66 2.97 1.08-6.29L2.85 9.45l6.32-.92L12 2.8z"></path>`,
};

/** 功能 id → 分类 id */
const FEATURE_CATEGORY: Record<string, string> = {
  wiki: "writing",
  "gp-review": "writing",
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
  "zip-import": "system",
};

/** 未登记功能的兜底分类 */
export const DEFAULT_CATEGORY = "system";

export function categoryOf(featureId: string): string {
  return FEATURE_CATEGORY[featureId] ?? DEFAULT_CATEGORY;
}
