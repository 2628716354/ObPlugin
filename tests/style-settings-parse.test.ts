/**
 * 样式设置（复刻 obsidian-style-settings）的校验/归一化层测试。
 *
 * 只覆盖纯逻辑：`@settings` YAML 里坏配置会被修正成什么值、产生什么告警。
 * 渲染层依赖 Obsidian 的 `Setting` 组件，交给手动验收。
 */
import { describe, expect, it } from "vitest";
import { validateAndNormalizeSetting } from "../src/features/style-settings/core/validate";
import { SettingType } from "../src/features/style-settings/core/types";
import type {
  ClassMultiToggle,
  ParsedCSSSettings,
  VariableNumber,
  VariableNumberSlider,
} from "../src/features/style-settings/core/types";
import { parseStyleSheet, settingRegExp } from "../src/features/style-settings/core/parse";
import yaml from "js-yaml";

describe("validateAndNormalizeSetting", () => {
  it("variable-number 缺 default 时补 0 并给出告警", () => {
    const { setting, warnings } = validateAndNormalizeSetting({
      id: "size",
      type: SettingType.VARIABLE_NUMBER,
      title: "字号",
    } as unknown as VariableNumber);

    expect((setting as VariableNumber).default).toBe(0);
    expect(warnings.map((w) => w.code)).toContain("MISSING_DEFAULT");
  });

  it("class-select 缺 allowEmpty 时默认 false 并给出告警", () => {
    const { setting, warnings } = validateAndNormalizeSetting({
      id: "layout",
      type: SettingType.CLASS_SELECT,
      title: "布局",
      options: ["wide", "narrow"],
    } as unknown as ClassMultiToggle);

    expect((setting as ClassMultiToggle).allowEmpty).toBe(false);
    expect(warnings.map((w) => w.code)).toContain("MISSING_ALLOW_EMPTY");
  });

  it("slider 的 min/max 颠倒时交换回来", () => {
    const { setting, warnings } = validateAndNormalizeSetting({
      id: "gap",
      type: SettingType.VARIABLE_NUMBER_SLIDER,
      title: "间距",
      default: 10,
      min: 80,
      max: 10,
      step: 1,
    } as unknown as VariableNumberSlider);

    const slider = setting as VariableNumberSlider;
    expect([slider.min, slider.max]).toEqual([10, 80]);
    expect(warnings.map((w) => w.code)).toContain("INVALID_SLIDER_RANGE");
  });

  it("未知类型原样保留且不产生告警（保持上游宽容行为）", () => {
    const { setting, warnings } = validateAndNormalizeSetting({
      id: "nope",
      type: "not-a-type",
      title: "坏配置",
    } as never);

    expect(setting).toMatchObject({ id: "nope", type: "not-a-type" });
    expect(warnings).toEqual([]);
  });
});

describe("@settings 注释块解析", () => {
  const block = `/* @settings
name: 演示主题
id: demo
settings:
  - id: accent
    title: 强调色
    type: variable-color
    format: hex
    default: '#ff6b6b'
  - id: max-width
    title: 正文宽度
    type: variable-number-slider
    default: 700
    min: 400
    max: 1200
    step: 10
*/
`;

  it("能从 CSS 文本里切出 YAML 并解析出设置项", () => {
    settingRegExp.lastIndex = 0; // 带 g 标志的共享正则，用前必须归零
    const match = settingRegExp.exec(block);
    expect(match).not.toBeNull();

    const raw = match![1].trim();
    const parsed = yaml.load(raw.replace(/\t/g, "    ")) as ParsedCSSSettings;

    expect(parsed.name).toBe("演示主题");
    expect(parsed.id).toBe("demo");
    expect(parsed.settings).toHaveLength(2);
    expect(parsed.settings[1]).toMatchObject({
      id: "max-width",
      type: "variable-number-slider",
      default: 700,
    });
  });

  it("解析出的每项都能通过校验且不产生告警", () => {
    settingRegExp.lastIndex = 0;
    const match = settingRegExp.exec(block)!;
    const parsed = yaml.load(match[1].trim()) as ParsedCSSSettings;
    const warnings = parsed.settings.flatMap(
      (item) => validateAndNormalizeSetting(item).warnings
    );
    expect(warnings).toEqual([]);
  });

  it("parseStyleSheet 能处理多块与坏 YAML，且不会漏掉后续块", () => {
    const css = `${block}
/* @settings
name: 坏配置
id: broken
settings: [ this is: not: valid
*/
${block.replace(/演示主题/g, "第二主题").replace(/id: demo/, "id: demo2")}`;
    const result = parseStyleSheet(css);
    expect(result.sections.map((section) => section.id)).toEqual(["demo", "demo2"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].name).toBe("坏配置");
  });
});
