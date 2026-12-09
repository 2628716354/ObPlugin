import { describe, expect, it } from "vitest";
import {
  buildStyleApplyPlan,
  formatColor,
} from "../src/features/style-settings/logic/apply";
import {
  exportStyleCss,
  exportValuesJson,
  parseValuesJson,
} from "../src/features/style-settings/logic/exchange";
import {
  localizedText,
  parseStyleSettings,
  parseStyleSettingsSources,
} from "../src/features/style-settings/logic/parse";
import type { ParsedStyleSettings, StyleSettingValues } from "../src/features/style-settings/logic/types";
import {
  defaultValueFor,
  dropConfigValues,
  mergeImportedValues,
  normalizeStyleSettingValues,
  settingKey,
} from "../src/features/style-settings/logic/values";

const CSS = `
/* @settings
name: 测试主题
id: demo
settings:
  -
    id: compact
    title: 紧凑模式
    title.zh: 紧凑模式（中）
    description: make it compact
    type: class-toggle
    addCommand: true
  -
    id: variant
    title: 变体
    type: class-select
    allowEmpty: false
    default: blue
    options:
      - blue
      - label: 红色
        value: red
  -
    id: font
    title: 字体
    type: variable-text
    default: sans-serif
    quotes: true
  -
    id: width
    title: 宽度
    type: variable-number-slider
    default: 42
    min: 10
    max: 100
    step: 5
    format: rem
  -
    id: accent
    title: 强调色
    type: variable-color
    format: rgb-split
    opacity: true
    default: '#007AFF'
    alt-format:
      - id: accent-hex
        format: hex
  -
    id: brand
    title: 品牌色
    type: variable-themed-color
    format: hex
    default-light: '#007AFF'
    default-dark: '#2DB253'
  -
    id: gradient
    title: 渐变
    type: color-gradient
    from: accent
    to: brand
    step: 50
    pad: 3
    format: hex
  -
    id: note
    title: 说明
    type: info-text
    description: '**提示**'
    markdown: true
  -
    id: group
    title: 分组
    type: heading
    level: 2
    collapsed: true
*/
`;

function configs(): ParsedStyleSettings[] {
  return parseStyleSettings(CSS, "test.css").configs;
}

describe("Style Settings 解析", () => {
  it("解析 @settings 注释块并保持控件顺序与类型", () => {
    const { configs: list, warnings } = parseStyleSettings(CSS, "test.css");
    expect(warnings).toEqual([]);
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("测试主题");
    expect(list[0].id).toBe("demo");
    expect(list[0].settings.map((item) => item.type)).toEqual([
      "class-toggle",
      "class-select",
      "variable-text",
      "variable-number-slider",
      "variable-color",
      "variable-themed-color",
      "color-gradient",
      "info-text",
      "heading",
    ]);
    expect(list[0].settings[2].quotes).toBe(true);
    expect(list[0].settings[1].options).toEqual([
      { label: "blue", value: "blue" },
      { label: "红色", value: "red" },
    ]);
    expect(list[0].settings[4].altFormats).toEqual([{ id: "accent-hex", format: "hex" }]);
  });

  it("本地化标题按 zh 回退到前缀，再回退原文", () => {
    const def = configs()[0].settings[0];
    expect(localizedText(def.titles, def.title, "zh-CN")).toBe("紧凑模式（中）");
    expect(localizedText(def.titles, def.title, "en")).toBe("紧凑模式");
  });

  it("坏 YAML 与缺字段变成警告，不影响其它配置", () => {
    const bad = parseStyleSettings(
      "/* @settings\nname: broken\nid: b\nsettings:\n  - : :\n*/\n" +
        "/* @settings\nname: good\nid: g\nsettings:\n  - id: x\n    title: X\n    type: variable-text\n    default: hi\n*/",
      "bad.css",
    );
    expect(bad.warnings.length).toBeGreaterThan(0);
    expect(bad.configs.map((item) => item.id)).toEqual(["g"]);
  });

  it("多个来源里重复配置 id 自动加后缀", () => {
    const same = parseStyleSettings(CSS, "b.css");
    const merged = parseStyleSettingsSources([
      { css: CSS, name: "a.css" },
      { css: same.configs[0].settings.length ? CSS : "", name: "b.css" },
    ]);
    expect(merged.configs.map((item) => item.id)).toEqual(["demo", "demo-2"]);
  });
});

describe("Style Settings 值与应用计划", () => {
  it("只保留有效键，并拒绝错误类型", () => {
    const list = configs();
    const normalized = normalizeStyleSettingValues(
      {
        [settingKey("demo", "compact")]: true,
        [settingKey("demo", "width")]: "55",
        [settingKey("demo", "accent")]: 123,
        [settingKey("ghost", "x")]: "removed",
        [settingKey("demo", "brand", "dark")]: "#112233",
      },
      list,
    );
    expect(normalized[settingKey("demo", "compact")]).toBe(true);
    expect(normalized[settingKey("demo", "width")]).toBe(55);
    expect(normalized[settingKey("demo", "accent")]).toBeUndefined();
    expect(normalized[settingKey("ghost", "x")]).toBeUndefined();
    expect(normalized[settingKey("demo", "brand", "dark")]).toBe("#112233");
    expect(defaultValueFor(list[0].settings[5], "light")).toBe("#007AFF");
  });

  it("class、文本、数字按协议输出 CSS", () => {
    const values: StyleSettingValues = {
      [settingKey("demo", "compact")]: true,
      [settingKey("demo", "variant")]: "red",
      [settingKey("demo", "font")]: "Georgia",
      [settingKey("demo", "width")]: 53,
    };
    const plan = buildStyleApplyPlan(configs(), values);
    expect(plan.classes).toEqual(["compact", "red"]);
    expect(plan.variables.font).toBe("'Georgia'");
    expect(plan.variables.width).toBe("55rem"); // 53 按 step=5 夹到 55
  });

  it("颜色格式覆盖 split / hex / alt-format 与双主题", () => {
    const plan = buildStyleApplyPlan(configs(), {});
    expect(plan.variables["accent-r"]).toBe("0");
    expect(plan.variables["accent-g"]).toBe("122");
    expect(plan.variables["accent-b"]).toBe("255");
    expect(plan.variables["accent-a"]).toBe("1");
    expect(plan.variables["accent-hex"]).toMatch(/^#007AFF$/i);
    expect(plan.themed.light.brand).toMatch(/^#007AFF$/i);
    expect(plan.themed.dark.brand).toMatch(/^#2DB253$/i);
  });

  it("8 种颜色输出格式都能生成变量", () => {
    const names = [
      "hex",
      "rgb",
      "rgb-values",
      "rgb-split",
      "hsl",
      "hsl-values",
      "hsl-split",
      "hsl-split-decimal",
    ] as const;
    for (const name of names) {
      const result = formatColor("c", "#007AFF", name, true);
      expect(Object.keys(result).length).toBeGreaterThan(0);
      expect(Object.values(result).every((value) => value.length > 0)).toBe(true);
    }
    expect(formatColor("c", "not-a-color", "hex", false)).toEqual({ c: "not-a-color" });
  });

  it("渐变按 step 与补零位数生成同配置内的颜色变量", () => {
    const plan = buildStyleApplyPlan(configs(), {});
    expect(plan.variables["gradient-000"]).toBeTruthy();
    expect(plan.variables["gradient-050"]).toBeTruthy();
    expect(plan.variables["gradient-100"]).toBeTruthy();
    expect(plan.variables["gradient-025"]).toBeUndefined();
  });

  it("重置与导入只影响已知配置", () => {
    const list = configs();
    const base: StyleSettingValues = {
      [settingKey("demo", "font")]: "Georgia",
      [settingKey("demo", "variant")]: "blue",
    };
    expect(dropConfigValues(base, "demo")).toEqual({});
    const merged = mergeImportedValues(base, { [settingKey("demo", "font")]: "Arial" }, list);
    expect(merged[settingKey("demo", "font")]).toBe("Arial");
    expect(merged[settingKey("demo", "variant")]).toBe("blue");
  });
});

describe("Style Settings 导入导出", () => {
  it("JSON 往返保留值，坏 JSON 返回 null", () => {
    const values = { [settingKey("demo", "font")]: "Arial" };
    expect(parseValuesJson(exportValuesJson(values))).toEqual(values);
    expect(parseValuesJson("not json")).toBeNull();
    expect(parseValuesJson("123")).toBeNull();
  });

  it("CSS 导出包含变量与主题块", () => {
    const css = exportStyleCss(configs(), {});
    expect(css).toContain("--font:");
    expect(css).toContain("body.theme-light.css-settings-manager");
    expect(css).toContain("body.theme-dark.css-settings-manager");
  });
});
