/**
 * 回收站浏览器的纯逻辑层：路径换算、大小 / 数量格式化、搜索过滤。
 *
 * 不依赖 obsidian / DOM，可直接单测；视图只负责把这里的结果映射成 DOM。
 * 回收站固定是 Vault 根目录下的 `.trash`（Obsidian「移到 Obsidian 回收站」的落点），
 * 与系统回收站无关。
 */

/** Obsidian 本地回收站目录（Vault 根下，文件浏览器默认看不到） */
export const TRASH_ROOT = ".trash";

/** 侧边栏视图类型 */
export const TRASH_VIEW_TYPE = "obplugin-trash-explorer";

/** 统一成 `/` 分隔，去掉末尾斜杠 */
export function normalizeSlashes(path: string): string {
  return String(path ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

/** 路径最后一段；根路径返回空串 */
export function trashBasename(path: string): string {
  const clean = normalizeSlashes(path);
  const slash = clean.lastIndexOf("/");
  return slash >= 0 ? clean.slice(slash + 1) : clean;
}

/** 父目录；没有上级时返回空串（恢复时表示放回 Vault 根目录） */
export function trashParentDir(path: string): string {
  const clean = normalizeSlashes(path);
  const slash = clean.lastIndexOf("/");
  return slash > 0 ? clean.slice(0, slash) : "";
}

/**
 * `.trash/Recipes/华夫饼.md` → `Recipes/华夫饼.md`。
 * 只有回收站内部保留了子目录结构时才能还原层级；Obsidian 删除时通常会把文件拍平到 `.trash` 根。
 */
export function restorePathOf(path: string): string {
  const clean = normalizeSlashes(path).replace(/^\/+/, "");
  if (!clean || clean === TRASH_ROOT) return "";
  const prefix = `${TRASH_ROOT}/`;
  return clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
}

/** 字节数 → 人类可读（1024 进制，单位与小数位和原插件一致） */
export function formatSize(bytes: number): string {
  const size = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  const units = [
    { size: 0, name: "B", digits: 0 },
    { size: 1024, name: "KB", digits: 1 },
    { size: 1024 ** 2, name: "MB", digits: 1 },
    { size: 1024 ** 3, name: "GB", digits: 1 },
  ];
  const best = units.reduce((current, unit) => (size >= unit.size ? unit : current), units[0]);
  return `${(size / (best.size || 1)).toFixed(best.digits)} ${best.name}`;
}

/** 文件夹摘要：直接子项里的文件 / 文件夹数量 */
export function formatFolderStats(kinds: readonly string[]): string {
  const files = kinds.filter((kind) => kind === "file").length;
  const folders = kinds.length - files;
  return `${files} 个文件，${folders} 个文件夹`;
}

/** 搜索：大小写不敏感的路径包含；空查询全部命中 */
export function matchesTrashQuery(path: string, query: string): boolean {
  const filter = String(query ?? "")
    .trim()
    .toLocaleUpperCase();
  return !filter || String(path ?? "").toLocaleUpperCase().includes(filter);
}

/** 视图树节点：item 是原始模型，nodes 是过滤后的子节点 */
export interface TrashViewNode<T extends TrashNodeLike> {
  item: T;
  nodes: Array<TrashViewNode<T>>;
}

/** 过滤所需的最小模型形状 */
export interface TrashNodeLike {
  path: string;
  kind: string;
  children?: readonly TrashNodeLike[];
}

/**
 * 按查询过滤成视图树：文件夹只要有后代命中就保留（这样能顺着文件夹找到目标），
 * 与 obsidian-trash-explorer 的行为一致。
 */
export function buildTrashViewNodes<T extends TrashNodeLike>(
  items: readonly T[],
  query: string,
): Array<TrashViewNode<T>> {
  const nodes: Array<TrashViewNode<T>> = [];
  for (const item of items) {
    const children =
      item.kind === "folder" ? buildTrashViewNodes((item.children ?? []) as readonly T[], query) : [];
    if (children.length > 0 || matchesTrashQuery(item.path, query)) {
      nodes.push({ item, nodes: children });
    }
  }
  return nodes;
}

/** 递归统计节点总数（状态栏显示用） */
export function countTrashNodes(nodes: readonly TrashViewNode<TrashNodeLike>[]): number {
  let total = 0;
  for (const node of nodes) {
    total += 1 + countTrashNodes(node.nodes);
  }
  return total;
}
