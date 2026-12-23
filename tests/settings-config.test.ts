import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  isFeatureEnabled,
  normalizeSettings,
  orderFeatures,
} from "../src/core/settings/config";
import { DEFAULT_PDF_SETTINGS } from "../src/features/export/pdf/options";

const DEFAULT_EXPORT_MODULE = {
  folder: "",
  fileNameTemplate: "",
  conflictMode: "overwrite",
  pdf: DEFAULT_PDF_SETTINGS,
};

describe("normalizeSettings", () => {
  it("空值、损坏或非对象输入都回落到完整默认结构", () => {
    for (const raw of [null, undefined, 0, 42, "broken", [], true]) {
      const settings = normalizeSettings(raw);
      expect(settings.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
      expect(settings.autoCheckUpdates).toBe(DEFAULT_SETTINGS.autoCheckUpdates);
      expect(settings.lastCheckAt).toBe(0);
      expect(settings.exportModule).toEqual(DEFAULT_EXPORT_MODULE);
    }
  });

  it("迁移旧版扁平字段 exportFolder / conflictMode", () => {
    const settings = normalizeSettings({
      exportFolder: "导出/DOCX",
      conflictMode: "rename",
      autoCheckUpdates: false,
      lastCheckAt: 1700000000000,
    });

    expect(settings.exportModule).toEqual({
      ...DEFAULT_EXPORT_MODULE,
      folder: "导出/DOCX",
      conflictMode: "rename",
    });
    expect(settings.autoCheckUpdates).toBe(false);
    expect(settings.lastCheckAt).toBe(1700000000000);
  });

  it("新命名空间字段优先于旧扁平字段", () => {
    const settings = normalizeSettings({
      exportFolder: "旧目录",
      conflictMode: "rename",
      exportModule: { folder: "新目录", conflictMode: "overwrite" },
    });

    expect(settings.exportModule).toEqual({
      ...DEFAULT_EXPORT_MODULE,
      folder: "新目录",
      conflictMode: "overwrite",
    });
  });

  it("字段类型非法时逐项回落，不影响其他字段", () => {
    const settings = normalizeSettings({
      autoCheckUpdates: "yes",
      lastCheckAt: Number.NaN,
      exportFolder: 42,
      conflictMode: "weird",
    });

    expect(settings.autoCheckUpdates).toBe(true);
    expect(settings.lastCheckAt).toBe(0);
    expect(settings.exportModule).toEqual(DEFAULT_EXPORT_MODULE);
  });

  it("每次返回独立的 exportModule，不共享默认对象引用", () => {
    const first = normalizeSettings(null);
    first.exportModule.folder = "被改过";

    expect(normalizeSettings(null).exportModule.folder).toBe("");
    expect(DEFAULT_SETTINGS.exportModule.folder).toBe("");
  });

  it("llm 命名空间补全默认值并夹紧非法数值", () => {
    const settings = normalizeSettings({
      llm: {
        provider: "anthropic",
        temperature: 5,
        maxTokens: -1,
        contextTokenBudget: 12,
        openai: { model: "custom-model" },
      },
    });

    expect(settings.llm.provider).toBe("anthropic");
    expect(settings.llm.temperature).toBe(2);
    expect(settings.llm.maxTokens).toBe(1);
    expect(settings.llm.contextTokenBudget).toBe(1000);
    expect(settings.llm.openai.model).toBe("custom-model");
    expect(settings.llm.openai.baseUrl).toBe(DEFAULT_SETTINGS.llm.openai.baseUrl);
    expect(settings.llm.anthropic.apiKey).toBe("");
    expect(settings.llm.acp.timeoutMs).toBe(120000);
  });

  it("每次返回独立的 llm 嵌套对象，不共享默认引用", () => {
    const first = normalizeSettings(null);
    first.llm.openai.apiKey = "被改过";
    first.llm.acp.command = "被改过";

    expect(normalizeSettings(null).llm.openai.apiKey).toBe("");
    // ACP 运行时由独立目录管理，旧的手动命令字段保持为空
    expect(normalizeSettings(null).llm.acp.agentId).toBe("claude-code");
  });

  it("升级时把旧默认 32k 上下文预算替换成模型容量，自定义值保留", () => {
    const migrated = normalizeSettings({
      schemaVersion: 7,
      llm: { contextTokenBudget: 32000 },
    });
    expect(migrated.llm.contextTokenBudget).toBe(1_000_000);

    const custom = normalizeSettings({
      schemaVersion: 7,
      llm: { contextTokenBudget: 64000 },
    });
    expect(custom.llm.contextTokenBudget).toBe(64000);

    const current = normalizeSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      llm: { contextTokenBudget: 32000 },
    });
    expect(current.llm.contextTokenBudget).toBe(32000);
  });

  it("最大回复 token 默认 16384，旧默认 4096 自动提升、自定义值保留", () => {
    expect(DEFAULT_SETTINGS.llm.maxTokens).toBe(16384);
    expect(normalizeSettings(null).llm.maxTokens).toBe(16384);

    const legacy = normalizeSettings({ schemaVersion: 35, llm: { maxTokens: 4096 } });
    expect(legacy.llm.maxTokens).toBe(16384);

    const customOld = normalizeSettings({ schemaVersion: 35, llm: { maxTokens: 8192 } });
    expect(customOld.llm.maxTokens).toBe(8192);

    const current = normalizeSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      llm: { maxTokens: 4096 },
    });
    expect(current.llm.maxTokens).toBe(4096);
  });

  it("llm 字段类型非法时逐项回落", () => {
    const settings = normalizeSettings({
      llm: {
        mode: "weird",
        provider: "bad",
        temperature: "hot",
        systemPrompt: 42,
        acp: "broken",
      },
    });

    expect(settings.llm.mode).toBe("api");
    expect(settings.llm.provider).toBe("openai");
    expect(settings.llm.temperature).toBe(DEFAULT_SETTINGS.llm.temperature);
    expect(settings.llm.systemPrompt).toBe(DEFAULT_SETTINGS.llm.systemPrompt);
    expect(settings.llm.acp).toEqual(DEFAULT_SETTINGS.llm.acp);
  });

  it("Wiki 根目录默认 AWiki，已有配置与空值保持原值", () => {
    expect(normalizeSettings(null).llm.wikiRoot).toBe("AWiki");
    expect(normalizeSettings({ llm: { wikiRoot: "LLM Wiki" } }).llm.wikiRoot).toBe("LLM Wiki");
    // 空字符串表示 Vault 根目录，不能被默认值覆盖
    expect(normalizeSettings({ llm: { wikiRoot: "" } }).llm.wikiRoot).toBe("");
  });

  it("标签默认开启且最多 5 个，非法值回落并夹紧", () => {
    expect(normalizeSettings(null).llm.tags).toEqual({ enabled: true, max: 5 });

    const clamped = normalizeSettings({ llm: { tags: { enabled: "yes", max: 99 } } });
    expect(clamped.llm.tags).toEqual({ enabled: true, max: 20 });
    expect(normalizeSettings({ llm: { tags: { max: 0 } } }).llm.tags.max).toBe(1);

    const disabled = normalizeSettings({ llm: { tags: { enabled: false, max: 3 } } });
    expect(disabled.llm.tags).toEqual({ enabled: false, max: 3 });
  });

  it("斜杠命令偏好默认全显示，已有配置规整后保留顺序与隐藏项", () => {
    const fresh = normalizeSettings(null);
    expect(fresh.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(fresh.llm.slashCommands.hidden).toEqual([]);
    expect(fresh.llm.slashCommands.order).toEqual([
      "ingest",
      "explore",
      "query",
      "lint",
      "init",
    ]);

    const saved = normalizeSettings({
      llm: {
        slashCommands: {
          hidden: ["lint", "unknown"],
          order: ["explore", "query", "bad"],
        },
      },
    });
    expect(saved.llm.slashCommands.hidden).toEqual(["lint"]);
    expect(saved.llm.slashCommands.order).toEqual([
      "explore",
      "query",
      "ingest",
      "lint",
      "init",
    ]);
    // 每次返回独立对象，避免不同会话共享默认数组
    expect(normalizeSettings(null).llm.slashCommands.order).not.toBe(
      fresh.llm.slashCommands.order,
    );
  });

  it("样式设置值默认空，非法值丢弃且每次返回独立对象", () => {
    const fresh = normalizeSettings(null);
    expect(fresh.styleSettings.values).toEqual({});

    const saved = normalizeSettings({
      styleSettings: {
        values: {
          "demo@@font": "Arial",
          "demo@@x": null,
          "": 1,
          "demo@@n": 12,
          // v1.35.0 自研实现留下的旧键（没有 @@），新实现读不到，直接丢弃
          "demo/font": "Old",
        },
      },
    });
    expect(saved.styleSettings.values).toEqual({ "demo@@font": "Arial", "demo@@n": 12 });
    expect(normalizeSettings(null).styleSettings.values).not.toBe(fresh.styleSettings.values);
    // 从独立 Style Settings 插件搬过一次就不再自动搬，避免重置后又长回来
    expect(fresh.styleSettings.migratedFromStandalone).toBe(false);
    expect(
      normalizeSettings({ styleSettings: { migratedFromStandalone: true } }).styleSettings
        .migratedFromStandalone,
    ).toBe(true);
  });

  it("管理栏配置列数默认 1 列，非法值夹到 1~4", () => {
    expect(normalizeSettings(null).styleSettings.gridColumns).toBe(1);
    expect(
      normalizeSettings({ styleSettings: { gridColumns: 3 } }).styleSettings.gridColumns,
    ).toBe(3);
    expect(
      normalizeSettings({ styleSettings: { gridColumns: 99 } }).styleSettings.gridColumns,
    ).toBe(4);
    expect(
      normalizeSettings({ styleSettings: { gridColumns: -5 } }).styleSettings.gridColumns,
    ).toBe(1);
    expect(
      normalizeSettings({ styleSettings: { gridColumns: "two" } }).styleSettings.gridColumns,
    ).toBe(1);
  });

  it("disabledFeatures 默认停用 AnyToMd 与表格增强、非法项丢弃并去重", () => {
    // 两者默认隐藏：卡片与右键菜单都不出现，需要时在功能管理里手动开启
    expect(normalizeSettings(null).disabledFeatures).toEqual(["any-to-md", "table-plus"]);
    expect(isFeatureEnabled(normalizeSettings(null), "any-to-md")).toBe(false);
    expect(isFeatureEnabled(normalizeSettings(null), "table-plus")).toBe(false);

    const settings = normalizeSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      disabledFeatures: ["wiki", " wiki ", 42, "", "export", "wiki"],
    });
    expect(settings.disabledFeatures).toEqual(["wiki", "export"]);
    expect(isFeatureEnabled(settings, "wiki")).toBe(false);
    expect(isFeatureEnabled(settings, "export")).toBe(false);
    // 不在停用列表里的功能默认启用，兼容后续新增功能
    expect(isFeatureEnabled(settings, "new-feature")).toBe(true);
  });

  it("老配置升级补齐停用的 AnyToMd 与表格增强，手动开启后不再被关掉", () => {
    const upgraded = normalizeSettings({ schemaVersion: 23, disabledFeatures: ["wiki"] });
    expect(upgraded.disabledFeatures).toEqual(["wiki", "any-to-md", "table-plus"]);

    // 单独只差表格增强的老配置：只补 table-plus
    const tableOnly = normalizeSettings({ schemaVersion: 25, disabledFeatures: ["any-to-md"] });
    expect(tableOnly.disabledFeatures).toEqual(["any-to-md", "table-plus"]);

    // 已是最新结构且用户自己移出停用列表：保持启用
    const reEnabled = normalizeSettings({
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      disabledFeatures: ["wiki"],
    });
    expect(reEnabled.disabledFeatures).toEqual(["wiki"]);
    expect(isFeatureEnabled(reEnabled, "any-to-md")).toBe(true);
    expect(isFeatureEnabled(reEnabled, "table-plus")).toBe(true);
  });

  it("featureOrder 默认空、非法项丢弃并去重", () => {
    expect(normalizeSettings(null).featureOrder).toEqual([]);

    const settings = normalizeSettings({
      featureOrder: ["style-settings", " style-settings ", 42, "", "export", "wiki", "export"],
    });
    expect(settings.featureOrder).toEqual(["style-settings", "export", "wiki"]);
  });

  it("favoriteFeatures 默认空，收藏顺序保留、非法项丢弃并去重", () => {
    expect(normalizeSettings(null).favoriteFeatures).toEqual([]);

    const settings = normalizeSettings({
      favoriteFeatures: ["hover-editor", " hover-editor ", null, "", "export", "wiki"],
    });
    // 收藏页按这个顺序展示，不能像 featureOrder 那样被重新排序
    expect(settings.favoriteFeatures).toEqual(["hover-editor", "export", "wiki"]);
  });

  it("左侧图标导航默认关闭，非布尔值回落", () => {
    expect(normalizeSettings(null).railNav).toBe(false);
    expect(normalizeSettings({ railNav: true }).railNav).toBe(true);
    expect(normalizeSettings({ railNav: "yes" }).railNav).toBe(false);
  });

  it("AnyToMd：默认全选两个转换器、AI 打分开启且分数线 7", () => {
    const fresh = normalizeSettings(null);
    expect(fresh.anyToMd).toEqual({
      enabled: true,
      converters: ["anydoc", "docling"],
      ai: { enabled: true, threshold: 7 },
    });
  });

  it("AnyToMd：旧版单选 converter 迁移成单元素列表", () => {
    expect(normalizeSettings({ schemaVersion: 22, anyToMd: { converter: "docling" } }).anyToMd)
      .toEqual({
        enabled: true,
        converters: ["docling"],
        ai: { enabled: true, threshold: 7 },
      });
    expect(normalizeSettings({ anyToMd: { converter: "anydoc", enabled: false } }).anyToMd)
      .toEqual({
        enabled: false,
        converters: ["anydoc"],
        ai: { enabled: true, threshold: 7 },
      });
  });

  it("AnyToMd：勾选列表去重并按固定顺序排列，空列表回退默认全选", () => {
    /** 顺序固定为 anydoc → docling，勾选先后不影响 */
    expect(
      normalizeSettings({ anyToMd: { converters: ["docling", "anydoc", "anydoc"] } }).anyToMd
        .converters,
    ).toEqual(["anydoc", "docling"]);
    expect(normalizeSettings({ anyToMd: { converters: ["docling"] } }).anyToMd.converters)
      .toEqual(["docling"]);
    // 认不出的值全部丢掉后没有剩余项，退回单个 anydoc
    expect(normalizeSettings({ anyToMd: { converters: ["markitdown"] } }).anyToMd.converters)
      .toEqual(["anydoc"]);
    expect(normalizeSettings({ anyToMd: { converters: [] } }).anyToMd.converters).toEqual([
      "anydoc",
      "docling",
    ]);
  });

  it("AnyToMd：AI 分数线夹到 1~10，非法值回落 7", () => {
    expect(normalizeSettings({ anyToMd: { ai: { threshold: 0 } } }).anyToMd.ai.threshold).toBe(1);
    expect(normalizeSettings({ anyToMd: { ai: { threshold: 99 } } }).anyToMd.ai.threshold).toBe(
      10,
    );
    expect(normalizeSettings({ anyToMd: { ai: { threshold: 8.6 } } }).anyToMd.ai.threshold).toBe(
      9,
    );
    expect(
      normalizeSettings({ anyToMd: { ai: { threshold: "high" } } }).anyToMd.ai.threshold,
    ).toBe(7);
    expect(normalizeSettings({ anyToMd: { ai: { enabled: false } } }).anyToMd.ai).toEqual({
      enabled: false,
      threshold: 7,
    });
  });

  it("清理附件：默认进 Obsidian 回收站、不排除目录、删完弹清单", () => {
    expect(normalizeSettings(null).cleanImages).toEqual({
      deleteOption: "obsidian-trash",
      excludedFolders: "",
      excludeSubfolders: false,
      logsModal: true,
    });
  });

  it("清理附件：删除去向非法值回落，开关与文本逐项校验", () => {
    expect(
      normalizeSettings({ cleanImages: { deleteOption: "permanent" } }).cleanImages.deleteOption,
    ).toBe("permanent");
    expect(
      normalizeSettings({ cleanImages: { deleteOption: "rm -rf" } }).cleanImages.deleteOption,
    ).toBe("obsidian-trash");

    const saved = normalizeSettings({
      cleanImages: {
        excludedFolders: "素材\nattachments",
        excludeSubfolders: "yes",
        logsModal: false,
      },
    });
    expect(saved.cleanImages).toEqual({
      deleteOption: "obsidian-trash",
      excludedFolders: "素材\nattachments",
      excludeSubfolders: false,
      logsModal: false,
    });
    // 每次返回独立对象，不共享默认引用
    const fresh = normalizeSettings(null);
    fresh.cleanImages.excludedFolders = "被改过";
    expect(normalizeSettings(null).cleanImages.excludedFolders).toBe("");
  });
});

describe("orderFeatures", () => {
  it("按保存顺序排列，未知 id 保持原相对顺序追加在末尾", () => {
    const features = [
      { id: "export", name: "导出" },
      { id: "wiki", name: "LLM 对话" },
      { id: "style-settings", name: "样式设置" },
      { id: "future", name: "未来功能" },
    ];

    const ordered = orderFeatures(features, ["style-settings", "wiki", "已删除功能"]);
    expect(ordered.map((item) => item.id)).toEqual([
      "style-settings",
      "wiki",
      "export",
      "future",
    ]);
    // 不改动输入数组
    expect(features.map((item) => item.id)).toEqual([
      "export",
      "wiki",
      "style-settings",
      "future",
    ]);
  });
});


describe("GP复盘设置", () => {
  it("默认路径为空，旧配置升级后补齐且非法值丢弃", () => {
    expect(normalizeSettings(null).gpReview).toEqual({
      dataSourcePath: "",
      targetPath: "",
    });
    const settings = normalizeSettings({
      schemaVersion: 36,
      gpReview: { dataSourcePath: "  AWiki/GP数据源.md  ", targetPath: 42 },
    });
    expect(settings.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(settings.gpReview).toEqual({
      dataSourcePath: "AWiki/GP数据源.md",
      targetPath: "",
    });
  });
});
