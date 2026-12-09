/**
 * 配色实验室纯逻辑。
 *
 * 不扫描 DOM、不依赖 Obsidian：输入是当前已解析的 @settings 分组与保存值，
 * 输出是「按角色生成的新颜色值」与对比度报告。角色识别只做启发式，
 * 找不到明确角色时按 setting id 稳定地分配一个过渡色，确保同一主题每次生成一致。
 */
import chroma from "chroma-js";
import { isValidSavedColor } from "./colors";
import { SettingType } from "./types";
import type { SettingValues, StyleSection, StyleSetting } from "./types";

export type PaletteMode = "light" | "dark";

export interface PaletteBase {
  primary: string;
  accent: string;
  background: string;
  text: string;
}

export interface PaletteLabState {
  base: Record<PaletteMode, PaletteBase>;
  /** 保存为 `sectionId@@settingId` / `sectionId@@settingId@@mode`；这些项不参与自动生成 */
  locked: string[];
}

export type PaletteRole = "primary" | "accent" | "background" | "text" | "muted" | "border" | "other";

export interface ColorTarget {
  sectionId: string;
  settingId: string;
  key: string;
  title: string;
  role: PaletteRole;
  mode: PaletteMode | null;
  current?: string;
}

export interface ContrastCheck {
  label: string;
  ratio: number;
  pass: boolean;
  minimum: number;
}

export const DEFAULT_PALETTE_LAB_STATE: PaletteLabState = {
  base: {
    light: {
      primary: "#7f7096",
      accent: "#d6336c",
      background: "#ffffff",
      text: "#1c1719",
    },
    dark: {
      primary: "#ff7096",
      accent: "#bd93f9",
      background: "#1e1e1e",
      text: "#f2f2f2",
    },
  },
  locked: [],
};

const BASE_KEYS: Array<keyof PaletteBase> = ["primary", "accent", "background", "text"];

function normalizeColor(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    return chroma(value).hex();
  } catch {
    return fallback;
  }
}

function normalizeBase(value: unknown, fallback: PaletteBase): PaletteBase {
  const data = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const out = { ...fallback };
  for (const key of BASE_KEYS) out[key] = normalizeColor(data[key], fallback[key]);
  return out;
}

/** 旧 data.json 没有 lab 字段时补齐默认基础色；坏颜色值单独回退，不影响别的项。 */
export function normalizePaletteLabState(value: unknown): PaletteLabState {
  const data = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const base = (data.base && typeof data.base === "object" ? data.base : {}) as Record<string, unknown>;
  const locked = Array.isArray(data.locked)
    ? Array.from(new Set(data.locked.filter((item): item is string => typeof item === "string" && !!item.trim())))
    : [];
  return {
    base: {
      light: normalizeBase(base.light, DEFAULT_PALETTE_LAB_STATE.base.light),
      dark: normalizeBase(base.dark, DEFAULT_PALETTE_LAB_STATE.base.dark),
    },
    locked,
  };
}

export function createDefaultPaletteLabState(): PaletteLabState {
  return normalizePaletteLabState(DEFAULT_PALETTE_LAB_STATE);
}

/** 标题/变量 id 的角色识别；文本类优先，避免 `--primary-text` 被当成主色。 */
export function detectPaletteRole(setting: StyleSetting): PaletteRole {
  const text = `${setting.id} ${setting.title} ${setting.description ?? ""}`.toLowerCase();
  if (/(muted|faint|subtle|secondary[-_ ]?text|次要文字|次要文本|弱化)/.test(text)) return "muted";
  if (/(border|divider|line|stroke|边框|分割)/.test(text)) return "border";
  if (/(background|bg|surface|背景|底色)/.test(text)) return "background";
  if (/(text|foreground|文字|文本|字体色)/.test(text)) return "text";
  if (/(accent|secondary|highlight|辅助|强调|次色|高亮)/.test(text)) return "accent";
  if (/(primary|main|theme|brand|主色|主题色|品牌色)/.test(text)) return "primary";
  return "other";
}

function readSettingColor(
  setting: StyleSetting,
  mode: PaletteMode,
  values: SettingValues,
): string | undefined {
  const saved = values[`${setting.id}@@${mode}`];
  if (isValidSavedColor(saved)) return saved;
  if (setting.type === SettingType.VARIABLE_THEMED_COLOR) {
    const themed = setting as { "default-light"?: string; "default-dark"?: string };
    const value = themed[mode === "light" ? "default-light" : "default-dark"];
    return isValidSavedColor(value) ? value : undefined;
  }
  if (setting.type === SettingType.VARIABLE_COLOR) {
    const value = (setting as { default?: string }).default;
    return isValidSavedColor(value) ? value : undefined;
  }
  return undefined;
}

function collectTargets(sections: StyleSection[], values: SettingValues): ColorTarget[] {
  const targets: ColorTarget[] = [];
  for (const section of sections) {
    for (const setting of section.settings) {
      if (setting.type === SettingType.VARIABLE_COLOR) {
        const key = `${section.id}@@${setting.id}`;
        const saved = values[key];
        targets.push({
          sectionId: section.id,
          settingId: setting.id,
          key,
          title: setting.title,
          role: detectPaletteRole(setting),
          mode: null,
          current: isValidSavedColor(saved) ? saved : readSettingColor(setting, "light", values),
        });
      } else if (setting.type === SettingType.VARIABLE_THEMED_COLOR) {
        for (const mode of ["light", "dark"] as const) {
          const key = `${section.id}@@${setting.id}@@${mode}`;
          targets.push({
            sectionId: section.id,
            settingId: setting.id,
            key,
            title: setting.title,
            role: detectPaletteRole(setting),
            mode,
            current: readSettingColor(setting, mode, values),
          });
        }
      }
    }
  }
  return targets;
}

/** 面板里展示的可调颜色项（含当前实际值），供锁定/自动切换使用。 */
export function listColorTargets(sections: StyleSection[], values: SettingValues): ColorTarget[] {
  return collectTargets(sections, values);
}

function hash(text: string): number {
  let value = 0;
  for (let i = 0; i < text.length; i += 1) value = (value * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(value);
}

function safeChroma(color: string, fallback: string) {
  try {
    return chroma(color);
  } catch {
    return chroma(fallback);
  }
}

function deriveRoleColor(role: PaletteRole, base: PaletteBase, target: ColorTarget) {
  const primary = safeChroma(base.primary, DEFAULT_PALETTE_LAB_STATE.base.light.primary);
  const accent = safeChroma(base.accent, DEFAULT_PALETTE_LAB_STATE.base.light.accent);
  const background = safeChroma(base.background, DEFAULT_PALETTE_LAB_STATE.base.light.background);
  const text = safeChroma(base.text, DEFAULT_PALETTE_LAB_STATE.base.light.text);
  switch (role) {
    case "primary":
      return primary;
    case "accent":
      return accent;
    case "background":
      return background;
    case "text":
      return text;
    case "muted":
      return chroma.mix(text, background, 0.45);
    case "border":
      return chroma.mix(text, background, 0.82);
    case "other": {
      const ratio = (hash(`${target.sectionId}::${target.settingId}`) % 60) / 100 + 0.2;
      return chroma.mix(primary, accent, ratio).mix(background, 0.12 + ratio * 0.22);
    }
  }
}

function formatColor(color: { alpha(): number; css(): string; hex(): string }, current?: string): string {
  let alpha = 1;
  if (current) {
    try {
      alpha = chroma(current).alpha();
    } catch {
      alpha = 1;
    }
  }
  if (alpha < 1) return chroma(color.css()).alpha(alpha).css();
  return color.hex();
}

/**
 * 按基础色生成所有可调颜色的新值。
 *
 * locked 中的键保持原样（不从输出里删除，避免调用方 merge 时误清掉）；
 * 非主题色用当前激活模式的基础色，主题色按各自的 light/dark 基础色生成。
 */
export function generatePaletteValues(
  sections: StyleSection[],
  values: SettingValues,
  lab: PaletteLabState,
  activeMode: PaletteMode,
): SettingValues {
  const locked = new Set(lab.locked);
  const out: SettingValues = {};
  for (const target of collectTargets(sections, values)) {
    if (locked.has(target.key)) continue;
    const base = lab.base[target.mode ?? activeMode];
    const color = deriveRoleColor(target.role, base, target);
    out[target.key] = formatColor(color, target.current);
  }
  return out;
}

/** 从亮色推导暗色基础色（或反向），保留主色/强调色的色相与大致饱和度。 */
export function deriveCounterpart(base: PaletteBase, from: PaletteMode, to: PaletteMode): PaletteBase {
  const shift = (color: string): string => {
    try {
      const target = safeChroma(color, DEFAULT_PALETTE_LAB_STATE.base.light.primary);
      return (to === "dark" ? target.brighten(0.7) : target.darken(0.7)).hex();
    } catch {
      return color;
    }
  };
  const result: PaletteBase = {
    primary: shift(base.primary),
    accent: shift(base.accent),
    background: to === "dark" ? "#1e1e1e" : "#ffffff",
    text: to === "dark" ? "#f2f2f2" : "#1c1719",
  };
  return result;
}

function contrast(a: string, b: string): number {
  try {
    return chroma.contrast(a, b);
  } catch {
    return 1;
  }
}

export function contrastReport(base: PaletteBase): ContrastCheck[] {
  const muted = chroma.mix(base.text, base.background, 0.45).hex();
  const onPrimary = contrast("#ffffff", base.primary) >= contrast("#000000", base.primary)
    ? "#ffffff"
    : "#000000";
  const checks: Array<[string, string, string, number]> = [
    ["正文 / 背景", base.text, base.background, 4.5],
    ["次要文字 / 背景", muted, base.background, 4.5],
    ["主色上的文字", onPrimary, base.primary, 4.5],
    ["强调色 / 背景", base.accent, base.background, 3],
  ];
  return checks.map(([label, from, to, minimum]) => {
    const ratio = contrast(from, to);
    return { label, ratio: Math.round(ratio * 100) / 100, pass: ratio >= minimum, minimum };
  });
}
