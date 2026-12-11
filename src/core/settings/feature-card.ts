/**
 * 功能卡片的统一标题区：标题 + 齿轮（命令 / 图标管理）+ 说明行。
 *
 * 四个功能卡片都走这里，保证「标题行 + 描述行」结构完全一致：
 * 卡片级补充说明统一挂在描述行最前面的 `?` 上，不再夹在标题和齿轮中间，
 * 这样每张卡片的标题行都只有「标题 + 齿轮」，高度自然对齐。
 */
import { capabilityGear } from "./capability-modal";

export interface FeatureCardHeaderOptions {
  /** 功能 id：齿轮用它去查该功能注册了哪些命令 / 图标 */
  featureId: string;
  title: string;
  desc: string;
  /** 卡片级补充说明：每个元素一行，挂在描述行最前面的 ? 图标上 */
  help?: string[];
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

export function featureCardHeader(options: FeatureCardHeaderOptions): string {
  // 用真实换行而不是 &#10;：属性值里的 `&#10;` 会被当成字面文本显示出来
  const help = options.help?.length
    ? `<span class="obplugin-help" data-tip="${escapeAttr(options.help.join("\n"))}">?</span>`
    : "";
  return `
    <div class="obplugin-card-header">
      <div class="obplugin-card-head">
        <span class="obplugin-card-title">${options.title}</span>${capabilityGear(options.featureId)}
      </div>
      <div class="obplugin-card-desc-row">
        ${help}
        <div class="obplugin-card-desc">${options.desc}</div>
      </div>
    </div>`;
}
