/**
 * 设置面板静态模板（@alpinejs/csp）。
 *
 * 结构约定：**顶部 hero 只放插件级信息**，功能卡片由各 feature 的 settingsCard() 提供。
 * 功能清单从 FeatureModule 列表生成：名称后的齿轮里列出所有功能与启用开关，
 * 停用的功能整张卡片隐藏。
 *
 * CSP 构建不支持任意 JS 表达式，模板里只绑定状态字段与组件方法。
 */
import { GITEE_REPO_URL, GITHUB_RELEASES_URL, GITHUB_REPO_URL } from "../config";
import { FAVORITES_CATEGORY, FEATURE_CATEGORIES, type FeatureCategory } from "./categories";

/** 设置面板中的一个功能块 */
export interface FeatureCard {
  id: string;
  name: string;
  /** settingsCard() 生成的卡片 HTML */
  html: string;
  /** 所属分类 id（见 categories.ts） */
  category: string;
}

/** 齿轮菜单里的功能项；sortLabel 用隐藏文本提供读屏名称，不触发 Obsidian tooltip */
export interface FeatureItem {
  id: string;
  name: string;
  enabled: boolean;
  sortLabel: string;
}

/** 插件级信息卡：名称、功能齿轮、仓库链接、版本徽标、自动检查更新、检查/更新按钮、状态行 */
function heroCard(): string {
  return `
  <div class="obplugin-hero">
    <div class="obplugin-hero-top">
      <div class="obplugin-name-row">
        <div class="obplugin-name">ObPlugin</div>
        <details class="obplugin-feature-menu-wrap">
          <summary class="obplugin-gear" data-tip="功能管理">
            <span class="obplugin-sr-only">功能管理</span>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3"></circle>
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
            </svg>
          </summary>
          <span class="obplugin-feature-backdrop" aria-hidden="true"></span>
          <div class="obplugin-feature-menu">
            <div class="obplugin-feature-menu-title">
              功能管理
              <span
                class="obplugin-help obplugin-help--inline"
                data-tip="停用后隐藏设置卡片，并移除对应命令与面板入口。"
                >?</span
              >
            </div>
            <div class="obplugin-feature-list" x-ref="featureList">
              <template x-for="item in featureItems" x-bind:key="item.id">
                <label
                  class="obplugin-feature-row obplugin-sort-row"
                  x-bind:data-sort-key="item.id"
                >
                  <span class="obplugin-feature-drag obplugin-sort-handle"
                    role="button" tabindex="0" x-on:click.stop.prevent="noop"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                      <circle cx="9" cy="6" r="1.5"></circle><circle cx="15" cy="6" r="1.5"></circle>
                      <circle cx="9" cy="12" r="1.5"></circle><circle cx="15" cy="12" r="1.5"></circle>
                      <circle cx="9" cy="18" r="1.5"></circle><circle cx="15" cy="18" r="1.5"></circle>
                    </svg>
                    <span class="obplugin-sr-only" x-text="item.sortLabel"></span>
                  </span>
                  <span class="obplugin-feature-name" x-text="item.name"></span>
                  <span class="obplugin-switch">
                    <input
                      type="checkbox"
                      x-bind:checked="item.enabled"
                      x-on:change="toggleFeature(item.id)"
                    />
                    <span class="obplugin-slider"></span>
                  </span>
                </label>
              </template>
            </div>
          </div>
        </details>
      </div>
      <div class="obplugin-hero-meta">
        <a class="obplugin-link" href="${GITEE_REPO_URL}" target="_blank" rel="noopener">Gitee</a>
        <span class="obplugin-sep">·</span>
        <a class="obplugin-link" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener">GitHub</a>
        <span class="obplugin-sep">·</span>
        <a class="obplugin-link" href="${GITHUB_RELEASES_URL}" target="_blank" rel="noopener">更新日志</a>
        <div class="obplugin-badge" x-text="badge"></div>
      </div>
    </div>
    <div class="obplugin-hero-desc">插件工具箱</div>

    <div class="obplugin-actions">
      <div class="obplugin-switch-row">
        <div class="obplugin-switch-group">
          <span class="obplugin-row-title">自动检查更新</span>
          <span class="obplugin-help" data-tip="启动时自动检查新版本，发现后弹窗提示，可在本面板内一键更新">?</span>
          <label class="obplugin-switch">
            <input type="checkbox" x-model="autoCheck" />
            <span class="obplugin-slider"></span>
          </label>
        </div>
        <div class="obplugin-switch-group">
          <span class="obplugin-row-title">左侧图标导航</span>
          <span class="obplugin-help" data-tip="分类标签收成左侧一列图标，悬停显示名称&#10;关掉则恢复顶部横排文字标签">?</span>
          <label class="obplugin-switch">
            <input type="checkbox" x-model="railNav" />
            <span class="obplugin-slider"></span>
          </label>
        </div>
      </div>
      <button class="obplugin-btn" type="button" x-bind:disabled="busy" x-on:click="primaryAction">
        <span x-text="busy ? '处理中…' : '检查更新'"></span>
      </button>
    </div>

    <div class="obplugin-status" x-bind:data-state="statusState">
      <span class="obplugin-dot"></span>
      <span x-text="statusText"></span>
      <span class="obplugin-help obplugin-help--inline" data-tip="并发查询多个版本源并取最新值&#10;发现新版本可直接覆盖安装并重载插件">?</span>
    </div>
  </div>`;
}

/** 功能模块通过 settingsCard() 贡献自己的卡片；按分类拆成标签页，停用的整块隐藏 */
export function buildTemplate(features: FeatureCard[]): string {
  const groups = FEATURE_CATEGORIES.map((category) => ({
    ...category,
    cards: features.filter((feature) => feature.category === category.id),
  })).filter((group) => group.cards.length > 0);

  const panels = groups
    .map(
      (group) => `
  <div class="obplugin-tab-panel" role="tabpanel" data-category="${group.id}" x-show="isTab('${group.id}')">
${group.cards
  .map(
    (feature) => `
    <div class="obplugin-feature-block" data-feature-id="${feature.id}" data-category="${group.id}" x-show="isFeatureOn('${feature.id}')">
${feature.html}
    </div>`,
  )
  .join("\n")}
  </div>`,
    )
    .join("\n");

  const favoritesPanel = `
  <div class="obplugin-tab-panel" role="tabpanel" data-category="${FAVORITES_CATEGORY.id}" x-show="isTab('${FAVORITES_CATEGORY.id}')">
    <div class="obplugin-fav-empty">还没有收藏的卡片：点卡片右上角的星标，就能把它钉到这一页。</div>
  </div>`;

  // 「收藏」页固定排在最前：即使一张都没收藏也保留入口，避免用户找不到收藏功能
  const tabs = [FAVORITES_CATEGORY, ...groups].map(tabButton).join("");

  return `
<div class="obplugin-root" x-data="obpluginSettings" x-bind:data-rail="railNav">
${heroCard()}
  <div class="obplugin-body">
    <div class="obplugin-nav" role="tablist">${tabs}
    </div>
    <div class="obplugin-panels">
${favoritesPanel}
${panels}
    </div>
  </div>
</div>
`;
}

/**
 * 一个分类标签：图标 + 文字。
 * 横排时只显示文字、竖排（左侧图标导航）时只显示图标，文字仍留在 DOM 里给读屏，
 * 悬停名称统一用 `data-tip`（走共享提示，不另写 aria-label）。
 */
function tabButton(category: FeatureCategory): string {
  return `
      <button
        type="button"
        role="tab"
        class="obplugin-tab"
        data-tip="${category.name}"
        x-bind:data-active="isTab('${category.id}')"
        x-on:click="selectTab('${category.id}')"
      >
        <span class="obplugin-tab-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${category.icon}</svg>
        </span>
        <span class="obplugin-tab-text">${category.name}</span>
      </button>`;
}
