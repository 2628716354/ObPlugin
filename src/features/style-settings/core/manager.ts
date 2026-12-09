/**
 * 样式设置状态与 CSS 下发内核。
 *
 * 保持三条性能红线：一个 style 标签、一次文本写入、派发 css-change 时带 source 供监听方忽略。
 * DOM 相关操作集中在这个类的 apply* 方法；纯计算部分导出函数供单测。
 */
import {
  generateColorVariables,
  generateGradientVariables,
  isValidSavedColor,
  type VariableKV,
} from "./colors";
import { SettingType } from "./types";
import type {
  ClassSelect,
  ClassToggle,
  ColorGradient,
  SettingValue,
  SettingValues,
  StyleSection,
  StyleSetting,
  VariableColor,
  VariableNumber,
  VariableNumberSlider,
  VariableSelect,
  VariableText,
  VariableThemedColor,
} from "./types";

export interface CssVarValues {
  light: string;
  dark: string;
  current: string;
}

export type CssVarLookup = (id: string) => CssVarValues;

export interface StyleConfig {
  settings: Record<string, Record<string, StyleSetting>>;
  gradients: Record<string, ColorGradient[]>;
}

export function buildStyleConfig(sections: StyleSection[]): StyleConfig {
  const config: StyleConfig = { settings: {}, gradients: {} };
  for (const section of sections) {
    config.settings[section.id] = {};
    for (const setting of section.settings) {
      config.settings[section.id][setting.id] = setting;
      if (setting.type === SettingType.COLOR_GRADIENT) {
        (config.gradients[section.id] ??= []).push(setting as ColorGradient);
      }
    }
  }
  return config;
}

function variableText(value: string, quotes: boolean | undefined): string {
  if (!quotes) return value;
  return value === '""' ? "" : `'${value}'`;
}

/** 计算三套 CSS 变量：通用、亮色专属、暗色专属。 */
export function buildVariableSets(
  values: SettingValues,
  config: StyleConfig,
  lookup: CssVarLookup,
): { base: VariableKV[]; light: VariableKV[]; dark: VariableKV[] } {
  const base: VariableKV[] = [];
  const light: VariableKV[] = [];
  const dark: VariableKV[] = [];
  const gradientBase: Record<string, string> = {};
  const gradientLight: Record<string, string> = {};
  const gradientDark: Record<string, string> = {};
  const gradientSections = new Set<string>();

  for (const [key, rawValue] of Object.entries(values)) {
    const [sectionId, settingId, modifier] = key.split("@@");
    const setting = config.settings[sectionId]?.[settingId];
    if (!setting) continue;

    switch (setting.type) {
      case SettingType.VARIABLE_NUMBER:
      case SettingType.VARIABLE_NUMBER_SLIDER: {
        const number = setting as VariableNumber | VariableNumberSlider;
        const value = rawValue !== undefined ? rawValue : number.default;
        base.push({ key: setting.id, value: `${value}${number.format ?? ""}` });
        break;
      }

      case SettingType.VARIABLE_TEXT:
      case SettingType.VARIABLE_SELECT: {
        const text = setting as VariableText | VariableSelect;
        const raw = rawValue !== undefined ? String(rawValue) : String(text.default ?? "");
        base.push({ key: setting.id, value: variableText(raw, text.quotes) });
        break;
      }

      case SettingType.VARIABLE_COLOR: {
        const color = setting as VariableColor;
        const raw = rawValue !== undefined ? String(rawValue) : color.default;
        if (!isValidSavedColor(raw)) break;
        gradientSections.add(sectionId);
        base.push(
          ...generateColorVariables(setting.id, color.format, raw, color.opacity, color["alt-format"]),
        );
        for (const kv of generateColorVariables(setting.id, "rgb", raw, color.opacity)) {
          gradientBase[kv.key] = kv.value;
        }
        break;
      }

      case SettingType.VARIABLE_THEMED_COLOR: {
        const color = setting as VariableThemedColor;
        const defaultKey = modifier === "light" ? "default-light" : "default-dark";
        const raw = rawValue !== undefined ? String(rawValue) : color[defaultKey];
        if (!isValidSavedColor(raw)) break;
        gradientSections.add(sectionId);
        const target = modifier === "light" ? light : dark;
        const candidates = modifier === "light" ? gradientLight : gradientDark;
        target.push(
          ...generateColorVariables(setting.id, color.format, raw, color.opacity, color["alt-format"]),
        );
        for (const kv of generateColorVariables(setting.id, "rgb", raw, color.opacity)) {
          candidates[kv.key] = kv.value;
        }
        break;
      }

      default:
        break;
    }
  }

  for (const sectionId of gradientSections) {
    for (const gradient of config.gradients[sectionId] ?? []) {
      const { from, to, format, step, pad = 0, id } = gradient;
      const pairs: Array<[VariableKV[], Record<string, string>, CssVarValues["light"]]> = [
        [light, gradientLight, lookup(to).light?.trim()],
        [dark, gradientDark, lookup(to).dark?.trim()],
        [base, gradientBase, lookup(to).current?.trim()],
      ];
      for (const [target, candidates, fallback] of pairs) {
        const fromColor = candidates[from];
        if (!fromColor) continue;
        const toColor = candidates[to] || fallback;
        if (!toColor) continue;
        target.push(...generateGradientVariables(id, fromColor, toColor, format, step, pad));
      }
    }
  }

  return { base, light, dark };
}

function declarations(vars: VariableKV[]): string {
  return vars.map(({ key, value }) => `--${key}: ${value};`).join(" ");
}

/** 生成唯一的 style 标签内容；顺序固定，避免每次改动产生整页抖动。 */
export function buildStyleText(sets: {
  base: VariableKV[];
  light: VariableKV[];
  dark: VariableKV[];
}): string {
  return [
    `body.css-settings-manager { ${declarations(sets.base)} }`,
    `body.theme-light.css-settings-manager { ${declarations(sets.light)} }`,
    `body.theme-dark.css-settings-manager { ${declarations(sets.dark)} }`,
  ].join(" ");
}

export interface StyleStoreHost {
  getCSSVar(id: string): CssVarValues;
  writeValues(values: SettingValues): void;
  onCssChanged(): void;
  onClassesChanged?(): void;
}

/** 可直接挂载到 head 的 style 标签 id；主题用它判断由谁接管 CSS 变量。 */
export const STYLE_TAG_ID = "css-settings-manager";

export class StyleSettingsStore {
  values: SettingValues = {};
  private config: StyleConfig = { settings: {}, gradients: {} };
  private readonly styleTag: HTMLStyleElement;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly host: StyleStoreHost) {
    this.styleTag = document.createElement("style");
    this.styleTag.id = STYLE_TAG_ID;
    document.head.appendChild(this.styleTag);
  }

  /** 值变化时通知预览等只读消费者；返回取消订阅函数。 */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  loadValues(values: SettingValues | null | undefined): void {
    this.values = { ...(values ?? {}) };
  }

  setSections(sections: StyleSection[]): void {
    this.config = buildStyleConfig(sections);
    let pruned = false;
    for (const key of Object.keys(this.values)) {
      const [sectionId, settingId] = key.split("@@");
      if (this.config.settings[sectionId] && !this.config.settings[sectionId][settingId]) {
        delete this.values[key];
        pruned = true;
      }
    }
    if (pruned) this.persist();
    this.refresh();
    this.notify();
  }

  get(sectionId: string, settingId: string): SettingValue | undefined {
    return this.values[`${sectionId}@@${settingId}`];
  }

  getSectionValues(sectionId: string, ids: string[]): SettingValues {
    const out: SettingValues = {};
    for (const id of ids) {
      const full = `${sectionId}@@${id}`;
      if (this.values[full] !== undefined) out[full] = this.values[full];
      for (const mode of ["dark", "light"]) {
        const themed = `${full}@@${mode}`;
        if (this.values[themed] !== undefined) out[themed] = this.values[themed];
      }
    }
    return out;
  }

  set(sectionId: string, settingId: string, value: SettingValue): void {
    this.values[`${sectionId}@@${settingId}`] = value;
    this.persist();
    this.refreshClasses();
  }

  clear(sectionId: string, settingId: string): void {
    delete this.values[`${sectionId}@@${settingId}`];
    this.persist();
    this.refreshClasses();
  }

  clearSection(sectionId: string): void {
    for (const key of Object.keys(this.values)) {
      if (key.split("@@")[0] === sectionId) delete this.values[key];
    }
    this.persist();
    this.refreshClasses();
  }

  /** 导入：整批覆盖后统一应用，避免每来一项就写一次 DOM。 */
  replaceAll(values: SettingValues): void {
    this.values = { ...values };
    this.persist();
    this.refreshClasses();
    this.refresh();
  }

  private persist(): void {
    this.host.writeValues({ ...this.values });
    this.notify();
  }

  refreshClasses(): void {
    this.removeClasses();
    this.applyClasses();
    this.host.onClassesChanged?.();
  }

  refresh(): void {
    const sets = buildVariableSets(this.values, this.config, (id) => this.host.getCSSVar(id));
    const text = buildStyleText(sets);
    if (this.styleTag.textContent !== text) this.styleTag.textContent = text;
    this.host.onCssChanged();
  }

  applyClasses(): void {
    for (const [sectionId, settings] of Object.entries(this.config.settings)) {
      for (const [settingId, setting] of Object.entries(settings)) {
        if (setting.type === SettingType.CLASS_TOGGLE) {
          const toggle = setting as ClassToggle;
          const value = this.get(sectionId, settingId);
          if (value === true || (value === undefined && toggle.default === true)) {
            document.body.classList.add(settingId);
          }
        } else if (setting.type === SettingType.CLASS_SELECT) {
          const select = setting as ClassSelect;
          const value = this.get(sectionId, settingId) ?? select.default ?? "none";
          if (value !== "none") document.body.classList.add(String(value));
        }
      }
    }
  }

  removeClasses(): void {
    for (const settings of Object.values(this.config.settings)) {
      for (const setting of Object.values(settings)) {
        if (setting.type === SettingType.CLASS_TOGGLE) {
          document.body.classList.remove(setting.id);
        } else if (setting.type === SettingType.CLASS_SELECT) {
          const options = (setting as ClassSelect).options ?? [];
          for (const option of options) {
            document.body.classList.remove(
              typeof option === "string" ? option : String(option.value),
            );
          }
        }
      }
    }
  }

  cleanup(): void {
    this.styleTag.remove();
    this.removeClasses();
  }
}
