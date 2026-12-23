import { describe, expect, it } from "vitest";
import {
  DEFAULT_CATEGORY,
  FEATURE_CATEGORIES,
  categoryOf,
} from "../src/core/settings/categories";
import { buildTemplate } from "../src/core/settings/template";

describe("设置面板分类", () => {
  it("每个功能都落到一个已登记的分类里", () => {
    const ids = [
      "export",
      "wiki",
      "style-settings",
      "file-ops",
      "any-to-md",
      "table-plus",
      "clean-images",
      "floating-toc",
      "hover-editor",
      "trash-explorer",
      "vault-switch",
      "zip-import",
      "gp-review",
    ];
    const known = new Set(FEATURE_CATEGORIES.map((item) => item.id));
    for (const id of ids) expect(known.has(categoryOf(id))).toBe(true);
  });

  it("未登记的功能回落到默认分类", () => {
    expect(categoryOf("brand-new-feature")).toBe(DEFAULT_CATEGORY);
  });

  it("模板按分类生成标签与分页，卡片落在对应页里", () => {
    const html = buildTemplate([
      { id: "export", name: "导出", category: "content", html: "<div>导出卡片</div>" },
      { id: "wiki", name: "LLM", category: "writing", html: "<div>对话卡片</div>" },
    ]);
    expect(html).toContain(`selectTab('content')`);
    expect(html).toContain(`selectTab('writing')`);
    expect(html).toContain(`x-show="isTab('content')"`);
    expect(html).toContain(`x-show="isTab('writing')"`);
    // 没有卡片的分类不生成空标签页
    expect(html).not.toContain(`selectTab('appearance')`);
    // 卡片落在各自分类的分页内
    const contentPanel = html.slice(html.indexOf(`data-category="content"`));
    expect(contentPanel).toContain("导出卡片");
  });

  it("固定生成「收藏」页且排在最前，带空提示供卡片移入", () => {
    const html = buildTemplate([
      { id: "export", name: "导出", category: "content", html: "<div>导出卡片</div>" },
    ]);
    expect(html).toContain(`selectTab('favorites')`);
    expect(html).toContain(`x-show="isTab('favorites')"`);
    expect(html).toContain(`data-category="favorites"`);
    expect(html).toContain("obplugin-fav-empty");
    // 收藏页标签在第一个分类标签之前
    expect(html.indexOf(`selectTab('favorites')`)).toBeLessThan(html.indexOf(`selectTab('content')`));
    // 卡片块带上所属分类：取消收藏时要按它挪回原分页
    expect(html).toContain(`data-feature-id="export" data-category="content"`);
  });

  it("分类标签同时带图标与文字，布局模式由 railNav 绑定", () => {
    const html = buildTemplate([
      { id: "export", name: "导出", category: "content", html: "<div>导出卡片</div>" },
    ]);
    // 左侧图标导航开关：data-rail 在根节点上，CSS 据此切换横排 / 竖排
    expect(html).toContain(`x-bind:data-rail="railNav"`);
    expect(html).toContain(`class="obplugin-nav"`);
    expect(html).toContain(`class="obplugin-tab-icon"`);
    expect(html).toContain(`class="obplugin-tab-text"`);
    // 竖排只显示图标，名称靠悬浮提示
    expect(html).toContain(`data-tip="导出与转换"`);
  });
});
