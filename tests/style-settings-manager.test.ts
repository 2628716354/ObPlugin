import { describe, expect, it } from "vitest";
import {
  buildStyleConfig,
  buildStyleText,
  buildVariableSets,
} from "../src/features/style-settings/core/manager";
import { SettingType } from "../src/features/style-settings/core/types";
import type { SettingValues, StyleSection } from "../src/features/style-settings/core/types";

const noVars = () => ({ light: "", dark: "", current: "" });

function section(): StyleSection {
  return {
    id: "demo",
    name: "演示",
    collapsed: true,
    settings: [
      {
        id: "width",
        type: SettingType.VARIABLE_NUMBER_SLIDER,
        title: "宽度",
        default: 100,
        min: 0,
        max: 200,
        step: 1,
        format: "px",
      },
      {
        id: "accent",
        type: SettingType.VARIABLE_COLOR,
        title: "强调色",
        default: "#ff0000",
        format: "rgb-values",
      },
      {
        id: "brand",
        type: SettingType.VARIABLE_THEMED_COLOR,
        title: "品牌色",
        "default-light": "#000000",
        "default-dark": "#ffffff",
        format: "hex",
        "alt-format": [],
      },
      {
        id: "scale",
        type: SettingType.COLOR_GRADIENT,
        title: "色阶",
        from: "accent",
        to: "external",
        format: "hex",
        step: 50,
      },
    ],
  };
}

describe("buildStyleConfig", () => {
  it("按 sectionId 建索引并单独收集渐变", () => {
    const config = buildStyleConfig([section()]);
    expect(Object.keys(config.settings.demo)).toEqual(["width", "accent", "brand", "scale"]);
    expect(config.gradients.demo).toHaveLength(1);
  });
});

describe("buildVariableSets", () => {
  it("数字带单位、颜色按格式展开、双主题色分别落到明暗集合", () => {
    const values: SettingValues = {
      "demo@@width": 120,
      "demo@@accent": "#336699",
      "demo@@brand@@light": "#123456",
      "demo@@brand@@dark": "#abcdef",
    };
    const sets = buildVariableSets(values, buildStyleConfig([section()]), (id) =>
      id === "external" ? { light: "#ffffff", dark: "#000000", current: "#eeeeee" } : noVars(),
    );

    expect(sets.base).toContainEqual({ key: "width", value: "120px" });
    expect(sets.base).toContainEqual({ key: "accent", value: "51, 102, 153" });
    expect(sets.light).toContainEqual({ key: "brand", value: "#123456" });
    expect(sets.dark).toContainEqual({ key: "brand", value: "#abcdef" });
    // 渐变从 accent 到 external，按 step=50 生成 3 档
    expect(sets.base.filter((kv) => kv.key.startsWith("scale-")).map((kv) => kv.key)).toEqual([
      "scale-0",
      "scale-50",
      "scale-100",
    ]);
  });

  it("坏颜色不写入 CSS，也不影响其它变量", () => {
    const sets = buildVariableSets(
      { "demo@@accent": "rgb(NaN, NaN, NaN)", "demo@@width": 10 },
      buildStyleConfig([section()]),
      noVars,
    );
    expect(sets.base).toEqual([{ key: "width", value: "10px" }]);
  });
});

describe("buildStyleText", () => {
  it("只产出一条通用 + 明暗两条选择器", () => {
    const text = buildStyleText({
      base: [{ key: "a", value: "1" }],
      light: [{ key: "b", value: "2" }],
      dark: [{ key: "c", value: "3" }],
    });
    expect(text).toContain("body.css-settings-manager");
    expect(text).toContain("body.theme-light.css-settings-manager");
    expect(text).toContain("body.theme-dark.css-settings-manager");
    expect(text).toContain("--a: 1;");
  });
});
