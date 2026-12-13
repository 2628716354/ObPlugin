/**
 * 卡片在分类页与「收藏」页之间的摆放。
 *
 * 卡片全局只有一个 DOM 节点：收藏**不复制**一份 HTML（那样会重复 id、
 * 让 Alpine 的 x-show / x-model 绑定失效），而是把整块 `.obplugin-feature-block`
 * 从原分类页挪进收藏页；取消收藏再按全局顺序挪回原分类页。
 * 节点在同一定时树内移动不会打断 Alpine 绑定，所以移动后照常响应状态变化。
 */
import { FAVORITES_CATEGORY } from "./categories";

/**
 * 按 `favorites` 顺序把收藏卡片放进收藏页，其余卡片按 `order` 还原到各自分类页。
 *
 * @param root 设置面板根节点（`.obplugin-root`）
 * @param order 全局卡片顺序（功能 id；决定各分类页内的先后）
 * @param favorites 收藏的功能 id，顺序即收藏页里的展示顺序
 */
export function placeFeatureCards(
  root: HTMLElement,
  order: string[],
  favorites: string[],
): void {
  const panels = new Map<string, HTMLElement>();
  root.querySelectorAll<HTMLElement>(".obplugin-tab-panel[data-category]").forEach((panel) => {
    const id = panel.dataset.category;
    if (id) panels.set(id, panel);
  });
  const favoritesPanel = panels.get(FAVORITES_CATEGORY.id);
  if (!favoritesPanel) return;

  const blocks = new Map<string, HTMLElement>();
  root
    .querySelectorAll<HTMLElement>(".obplugin-feature-block[data-feature-id]")
    .forEach((block) => {
      const id = block.dataset.featureId;
      if (id) blocks.set(id, block);
    });

  // 先按收藏顺序把卡片移进收藏页（appendChild 会顺带把它从原分页摘掉）
  const pinned = new Set<string>();
  for (const id of favorites) {
    const block = blocks.get(id);
    if (!block) continue;
    pinned.add(id);
    favoritesPanel.appendChild(block);
  }

  // 剩下的卡片按全局顺序还原到各自分类页；已在正确分页的 appendChild 只是原位重排
  for (const id of order) {
    if (pinned.has(id)) continue;
    const block = blocks.get(id);
    if (!block) continue;
    const panel = panels.get(block.dataset.category ?? "");
    if (panel && panel !== favoritesPanel) panel.appendChild(block);
  }

  const empty = favoritesPanel.querySelector<HTMLElement>(".obplugin-fav-empty");
  if (empty) empty.hidden = pinned.size > 0;
}
