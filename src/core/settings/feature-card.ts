/**
 * 功能卡片的统一标题区：标题 + 齿轮（命令 / 图标管理）+ 右上角收藏星标 + 说明行。
 *
 * 四个功能卡片都走这里，保证「标题行 + 描述行」结构完全一致：
 * 卡片级补充说明统一挂在描述行最前面的 `?` 上，不再夹在标题和齿轮中间，
 * 这样每张卡片的标题行都只有「标题 + 齿轮 + 星标」，高度自然对齐。
 */
import { capabilityGear } from "./capability-modal";
import { escapeAttr, tipText } from "./setting-row";

export interface FeatureCardHeaderOptions {
  /** 功能 id：齿轮用它去查该功能注册了哪些命令 / 图标 */
  featureId: string;
  title: string;
  desc: string;
  /** 卡片级补充说明：每个元素一行，挂在描述行最前面的 ? 图标上 */
  help?: string[];
}

/** 右上角收藏星标：收藏后卡片会被移进「收藏」页，再点一次取消 */
function favoriteStar(featureId: string): string {
  const id = escapeAttr(featureId);
  return `
        <button
          class="obplugin-card-star"
          type="button"
          data-feature-id="${id}"
          data-tip="收藏到「收藏」页"
          x-bind:data-active="isFavorite('${id}')"
          x-on:click.stop="toggleFavorite('${id}')"
        >
          <span class="obplugin-sr-only">收藏</span>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d="M12 2.8l2.83 5.73 6.32.92-4.57 4.46 1.08 6.29L12 17.23l-5.66 2.97 1.08-6.29L2.85 9.45l6.32-.92L12 2.8z"></path>
          </svg>
        </button>`;
}

export function featureCardHeader(options: FeatureCardHeaderOptions): string {
  // 用真实换行而不是 &#10;：属性值里的 `&#10;` 会被当成字面文本显示出来
  const help = options.help?.length
    ? `<span class="obplugin-help" data-tip="${escapeAttr(tipText(options.help))}">?</span>`
    : "";
  return `
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">${options.title}</span>${capabilityGear(options.featureId)}${favoriteStar(options.featureId)}
      </div>
      <div class="obplugin-card-desc-row">
        ${help}
        <div class="obplugin-card-desc">${options.desc}</div>
      </div>
    </div>`;
}
