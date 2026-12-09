import { describe, expect, it } from "vitest";
import {
  contrastReport,
  deriveCounterpart,
  detectPaletteRole,
  generatePaletteValues,
  listColorTargets,
  normalizePaletteLabState,
  type PaletteLabState,
} from "../src/features/style-settings/core/palette";
import { SettingType } from "../src/features/style-settings/core/types";
import type { StyleSection } from "../src/features/style-settings/core/types";

const sections: StyleSection[] = [
  {
    id: "theme",
    name: "Theme",
    collapsed: false,
    settings: [
      {
        id: "accent-color",
        type: SettingType.VARIABLE_THEMED_COLOR,
        title: "强调色",
        "default-light": "#ff0000",
        "default-dark": "#ff8080",
        format: "hex",
      },
      {
        id: "background-primary",
        type: SettingType.VARIABLE_THEMED_COLOR,
        title: "背景",
        "default-light": "#ffffff",
        "default-dark": "#000000",
        format: "hex",
      },
      {
        id: "theme-primary",
        type: SettingType.VARIABLE_COLOR,
        title: "主色",
        default: "#123456",
        format: "hex",
      },
      {
        id: "text-faint",
        type: SettingType.VARIABLE_COLOR,
        title: "次要文字",
        default: "#777777",
        format: "hex",
      },
      {
        id: "font-size",
        type: SettingType.VARIABLE_NUMBER,
        title: "字号",
        default: 16,
        format: "px",
      },
    ],
  },
];

function lab(overrides: Partial<PaletteLabState> = {}): PaletteLabState {
  return normalizePaletteLabState({ ...overrides });
}

describe("配色实验室", () => {
  it("规整旧配置并隔离坏颜色", () => {
    const state = normalizePaletteLabState({
      base: {
        light: { primary: "#abcdef", background: "not-a-color" },
      },
      locked: ["a", "a", "", 7],
    });
    expect(state.base.light.primary).toBe("#abcdef");
    expect(state.base.light.background).not.toBe("not-a-color");
    expect(state.locked).toEqual(["a"]);
  });

  it("按标题识别颜色角色，文本类优先于主色", () => {
    expect(detectPaletteRole(sections[0].settings[0])).toBe("accent");
    expect(detectPaletteRole(sections[0].settings[1])).toBe("background");
    expect(detectPaletteRole(sections[0].settings[2])).toBe("primary");
    expect(detectPaletteRole(sections[0].settings[3])).toBe("muted");
    expect(detectPaletteRole(sections[0].settings[4])).toBe("other");
  });

  it("只列出颜色控件，主题色按亮暗拆成两项", () => {
    const targets = listColorTargets(sections, {});
    expect(targets.map((target) => target.key)).toEqual([
      "theme@@accent-color@@light",
      "theme@@accent-color@@dark",
      "theme@@background-primary@@light",
      "theme@@background-primary@@dark",
      "theme@@theme-primary",
      "theme@@text-faint",
    ]);
  });

  it("按基础色生成颜色值并跳过锁定项", () => {
    const state = lab({ locked: ["theme@@accent-color@@dark"] });
    const values = generatePaletteValues(sections, {}, state, "light");
    expect(values["theme@@background-primary@@light"]).toBe("#ffffff");
    expect(values["theme@@background-primary@@dark"]).toBe("#1e1e1e");
    expect(values["theme@@accent-color@@light"]).toBe("#d6336c");
    expect(values["theme@@accent-color@@dark"]).toBeUndefined();
    expect(values["theme@@theme-primary"]).toBe("#7f7096");
    expect(values["theme@@font-size"]).toBeUndefined();
  });

  it("保留原色的透明度", () => {
    const values = generatePaletteValues(
      sections,
      { "theme@@theme-primary": "rgba(18, 52, 86, 0.5)" },
      lab(),
      "light",
    );
    expect(values["theme@@theme-primary"]).toContain("0.5");
  });

  it("生成对应模式时保留基础色相并给出可用对比度报告", () => {
    const dark = deriveCounterpart(
      { primary: "#7f7096", accent: "#d6336c", background: "#ffffff", text: "#1c1719" },
      "light",
      "dark",
    );
    expect(dark.background).toBe("#1e1e1e");
    expect(dark.text).toBe("#f2f2f2");
    expect(dark.primary).not.toBe("#7f7096");

    const checks = contrastReport(lab().base.light);
    expect(checks).toHaveLength(4);
    expect(checks[0].ratio).toBeGreaterThan(4.5);
    expect(checks.every((check) => check.ratio > 1)).toBe(true);
  });
});
