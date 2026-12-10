/** 自研样式设置控件：每种 @settings 类型对应一个 Obsidian Setting 行。 */
import { Component, MarkdownRenderer, Setting, debounce, setIcon } from "obsidian";
import {
  isValidColor,
  isValidSavedColor,
} from "../core/colors";
import { label, localizedDescription, localizedTitle } from "../core/locale";
import { parseNumericInput } from "../core/numbers";
import { SettingType } from "../core/types";
import type {
  ClassSelect,
  ClassToggle,
  InfoText,
  SelectOption,
  StyleSetting,
  VariableColor,
  VariableNumber,
  VariableNumberSlider,
  VariableSelect,
  VariableText,
  VariableThemedColor,
} from "../core/types";
import type { CssVarValues, StyleSettingsStore } from "../core/manager";
import {
  findSchemeForValues,
  isSchemeSelector,
  schemeIdFromOption,
  schemeOptionValue,
  type StyleScheme,
} from "../core/schemes";
import { addInfoIcon, attachTooltip } from "../../../core/ui/tooltip";
import { closeColorPickers, openColorPicker } from "./color-picker";

const markdownHost = new Component();

type Dropdown = ReturnType<Parameters<Setting["addDropdown"]>[0]>;

export interface ControlHost {
  store: StyleSettingsStore;
  getCSSVar(id: string): CssVarValues;
  /** 紧凑模式：描述与默认值收进标题旁的 ⓘ 图标悬浮提示，不再占整行 */
  compact?: boolean;
  /** 已保存的整体配色方案；只在「整体配色」下拉里注入 */
  schemes?: readonly StyleScheme[];
  /** 应用配色方案（整批换设置值） */
  applyScheme?(id: string): void;
}

/**
 * 还原按钮：和控件放在同一行。
 *
 * 不能用 `Setting.addExtraButton`：它把按钮追加在控件后面，下拉框 / 输入框又是
 * `width:100%`，在紧凑网格里按钮会被挤到下一行（只剩一个孤零零的 ↺）。
 * 这里在 `controlEl` 里包一层 flex 行，把已有控件移进去，再追加按钮。
 */
function addInlineReset(row: Setting, onReset: () => void): void {
  const controlEl = row.controlEl;
  const wrap = controlEl.createDiv({ cls: "obplugin-control-row" });
  Array.from(controlEl.children).forEach((child) => {
    if (child !== wrap) wrap.appendChild(child);
  });
  const button = wrap.createEl("button", {
    cls: "obplugin-reset-btn clickable-icon",
    attr: { type: "button" },
  });
  setIcon(button, "reset");
  attachTooltip(button, label("Restore default"));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    onReset();
  });
}

interface DefaultEntry {
  label: string;
  value: string;
}

/**
 * 描述 / 默认值的统一出口。
 * 紧凑模式只渲染一个 ⓘ 图标 + 自研的即时悬浮提示（不用原生 title：要等约 1 秒；
 * 也不用 aria-label：Obsidian 会另生成一层会残留的 tooltip）；普通模式保留上游的小字排版。
 */
function applyDescription(
  row: Setting,
  description: string | undefined,
  defaults: DefaultEntry[],
  compact: boolean,
): void {
  const lines = [description?.trim(), ...defaults.map((d) => `${d.label} ${d.value}`)]
    .filter((line): line is string => Boolean(line));
  if (!lines.length) return;

  if (compact) {
    addInfoIcon(row.nameEl, lines);
    return;
  }

  if (description) row.setDesc(description);
  for (const entry of defaults) {
    row.descEl.createEl("small", {}, (small) => {
      small.createEl("strong", { text: `${entry.label}: ` });
      small.appendText(entry.value);
    });
    row.descEl.createEl("br");
  }
}

function defaultEntry(value: string): DefaultEntry[] {
  return [{ label: label("Default:"), value }];
}

/** 供 CSS 决定控件在紧凑网格里是否占满整行。 */
function controlKind(type: string): string {
  switch (type) {
    case SettingType.CLASS_TOGGLE: return "toggle";
    case SettingType.CLASS_SELECT:
    case SettingType.VARIABLE_SELECT: return "select";
    case SettingType.VARIABLE_COLOR: return "color";
    case SettingType.VARIABLE_THEMED_COLOR: return "themed-color";
    case SettingType.VARIABLE_NUMBER_SLIDER: return "slider";
    case SettingType.INFO_TEXT: return "info";
    default: return "text";
  }
}

/**
 * 主题可以用「没有 value 的选项」当分组小标题（Blue Topaz 的
 * `=↓😺 Created by Topaz Community 🐵↓=` 就是写成 `value: null` 的）。
 * 这类选项只显示、不可选：选中的话会把字符串 "null" 当成 body class 写上。
 */
function isDividerOption(option: string | SelectOption): boolean {
  return typeof option !== "string" && (option.value === null || option.value === undefined || option.value === "");
}

/**
 * 普通下拉 + 用户配色方案。
 *
 * 方案是「一整份设置快照」，所以选中方案时不能把带前缀的值写进设置（它会变成
 * 一个不存在的 body class），而是整批应用。当前值正好等于某方案时下拉回显方案名；
 * 用户动过任意一项后就不再相等，回落到主题选项，等价于「自定义」状态。
 */
function wireSelect(
  dropdown: Dropdown,
  sectionId: string,
  setting: StyleSetting,
  options: Array<string | SelectOption>,
  fallback: string,
  host: ControlHost,
): void {
  for (const option of options) {
    if (typeof option === "string") {
      dropdown.addOption(option, option);
    } else if (isDividerOption(option)) {
      dropdown.selectEl.createEl("option", {
        text: option.label,
        attr: { disabled: "true" },
      });
    } else {
      dropdown.addOption(option.value, option.label);
    }
  }

  const schemes = isSchemeSelector(setting) ? (host.schemes ?? []) : [];
  for (const scheme of schemes) {
    dropdown.addOption(schemeOptionValue(scheme.id), `🎨 ${scheme.name}`);
  }

  const matched = schemes.length ? findSchemeForValues(host.store.values, schemes) : null;
  const current = host.store.get(sectionId, setting.id);
  dropdown.setValue(
    matched ? schemeOptionValue(matched.id) : typeof current === "string" ? current : fallback,
  );

  dropdown.onChange((next: string) => {
    const schemeId = schemeIdFromOption(next);
    if (schemeId) {
      host.applyScheme?.(schemeId);
      return;
    }
    host.store.set(sectionId, setting.id, next);
  });
}

/** 色块 + 自研取色面板：只画一个 26px 色块，点击才建面板（主题动辄上百个颜色项） */
interface ColorSwatch {
  /** 程序化设置颜色（还原默认值用） */
  setColor(color: string): void;
}

function createSwatch(
  parent: HTMLElement,
  initial: string,
  options: {
    opacity?: boolean;
    swatches?: string[];
    onSave: (hex: string) => void;
  },
): ColorSwatch {
  let color = isValidColor(initial) ? initial : "#000000";
  const button = parent.createEl("button", {
    cls: "obplugin-swatch",
    attr: { type: "button" },
  });
  const paint = (value: string): void => button.style.setProperty("--obplugin-swatch", value);
  paint(color);
  attachTooltip(button, label("Pick color"));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    // 已经开着同一色块的面板：再点一次就收起
    if (button.hasAttribute("data-picker-open")) {
      button.removeAttribute("data-picker-open");
      closeColorPickers(button.ownerDocument);
      return;
    }
    openColorPicker(button, {
      color,
      opacity: options.opacity,
      swatches: options.swatches,
      onSave: (hex) => {
        color = hex;
        paint(hex);
        options.onSave(hex);
      },
    });
    button.setAttribute("data-picker-open", "1");
  });
  return {
    setColor: (next: string): void => {
      color = next;
      paint(next);
    },
  };
}

/** 渲染一行设置；未知类型直接跳过，保持上游的宽容行为。 */
export function renderControl(
  parent: HTMLElement,
  sectionId: string,
  setting: StyleSetting,
  host: ControlHost,
): void {
  const title = localizedTitle(setting);
  const description = localizedDescription(setting);
  const { store } = host;
  const compact = host.compact ?? false;
  const row = new Setting(parent).setName(title);
  row.settingEl.dataset.id = setting.id;
  row.settingEl.dataset.control = controlKind(setting.type);

  switch (setting.type) {
    case SettingType.INFO_TEXT: {
      const info = setting as InfoText;
      row.setClass(compact ? "obplugin-setting-info-row" : "style-settings-info-text");
      if (!compact && info.markdown && description) {
        void MarkdownRenderer.renderMarkdown(description, row.descEl, "", markdownHost);
        row.descEl.addClass("style-settings-markdown");
      } else {
        applyDescription(row, description, [], compact);
      }
      break;
    }

    case SettingType.CLASS_TOGGLE: {
      const toggle = setting as ClassToggle;
      applyDescription(row, description, [], compact);
      let toggleEl: ReturnType<Parameters<Setting["addToggle"]>[0]> | null = null;
      row.addToggle((component) => {
        toggleEl = component;
        const value = store.get(sectionId, setting.id);
        component.setValue(value !== undefined ? Boolean(value) : Boolean(toggle.default));
        component.onChange((next) => store.set(sectionId, setting.id, next));
      });
      addInlineReset(row, () => {
        toggleEl?.setValue(Boolean(toggle.default));
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.CLASS_SELECT: {
      const select = setting as ClassSelect;
      applyDescription(row, description, [
        { label: label("Default:"), value: select.default ?? label("Restore default") },
      ], compact);
      let dropdown: Dropdown | null = null;
      row.addDropdown((component) => {
        dropdown = component;
        const options: Array<string | SelectOption> = select.allowEmpty
          ? [{ value: "none", label: "" }, ...(select.options ?? [])]
          : (select.options ?? []);
        wireSelect(component, sectionId, setting, options, select.default ?? "none", host);
      });
      addInlineReset(row, () => {
        dropdown?.setValue(select.default ?? "none");
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.VARIABLE_TEXT:
    case SettingType.VARIABLE_NUMBER: {
      const textSetting = setting as VariableText | VariableNumber;
      applyDescription(row, description, defaultEntry(String(textSetting.default)), compact);
      let input: ReturnType<Parameters<Setting["addText"]>[0]> | null = null;
      row.addText((component) => {
        input = component;
        const value = store.get(sectionId, setting.id);
        component.setValue(value !== undefined ? String(value) : String(textSetting.default));
        component.onChange(
          debounce((raw: string) => {
            if (setting.type === SettingType.VARIABLE_NUMBER) {
              const parsed = parseNumericInput(raw);
              if (parsed !== null) store.set(sectionId, setting.id, parsed);
            } else {
              store.set(sectionId, setting.id, sanitizeVariableText(raw));
            }
          }, 250, true),
        );
      });
      addInlineReset(row, () => {
        input?.setValue(String(textSetting.default));
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.VARIABLE_NUMBER_SLIDER: {
      const sliderSetting = setting as VariableNumberSlider;
      applyDescription(row, description, defaultEntry(String(sliderSetting.default)), compact);
      let slider: ReturnType<Parameters<Setting["addSlider"]>[0]> | null = null;
      row.addSlider((component) => {
        slider = component;
        component.setLimits(sliderSetting.min, sliderSetting.max, sliderSetting.step);
        component.setDynamicTooltip();
        const value = store.get(sectionId, setting.id);
        component.setValue(typeof value === "number" ? value : sliderSetting.default);
        component.onChange(
          debounce((next) => store.set(sectionId, setting.id, next), 250, true),
        );
      });
      addInlineReset(row, () => {
        slider?.setValue(sliderSetting.default);
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.VARIABLE_SELECT: {
      const select = setting as VariableSelect;
      applyDescription(row, description, defaultEntry(select.default), compact);
      let dropdown: Dropdown | null = null;
      row.addDropdown((component) => {
        dropdown = component;
        wireSelect(component, sectionId, setting, select.options ?? [], select.default, host);
      });
      addInlineReset(row, () => {
        dropdown?.setValue(select.default);
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.VARIABLE_COLOR: {
      const color = setting as VariableColor;
      let fallback = color.default;
      if (!isValidColor(fallback)) fallback = host.getCSSVar(setting.id).current?.trim();
      if (!isValidColor(fallback)) break;
      applyDescription(row, description, defaultEntry(fallback), compact);
      const saved = store.get(sectionId, setting.id);
      const initial = isValidSavedColor(saved) ? saved : fallback;
      const swatches = [fallback, ...(isValidSavedColor(saved) ? [saved] : [])]
        .filter(isValidColor);
      const picker = createSwatch(row.controlEl, initial, {
        opacity: Boolean(color.opacity),
        swatches,
        onSave: (hex) => store.set(sectionId, setting.id, hex),
      });
      addInlineReset(row, () => {
        picker.setColor(fallback);
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.VARIABLE_THEMED_COLOR: {
      const themed = setting as VariableThemedColor;
      applyDescription(row, description, [
        { label: "Default (light):", value: themed["default-light"] },
        { label: "Default (dark):", value: themed["default-dark"] },
      ], compact);
      // 明暗两色左右并排：上下堆叠时每个颜色项要占近 100px 高，主题动辄几十个
      // 双主题色，一屏只能看三四个；并排后高度减半、左右各带一个小标签。
      const wrapper = row.controlEl.createDiv({ cls: "themed-color-wrapper" });
      for (const mode of ["light", "dark"] as const) {
        const key = `${setting.id}@@${mode}`;
        const defaultColor = themed[`default-${mode}`];
        const saved = store.get(sectionId, key);
        // 主题里 `default-light` / `default-dark` 可能缺字段或写成空串；取色面板
        // 只认真实颜色，这里统一兜到一个合法色值，swatches 也只留合法的。
        const fallback = isValidColor(defaultColor) ? defaultColor : "#000000";
        const initial = isValidSavedColor(saved) ? saved : fallback;
        const slot = wrapper.createDiv({
          cls: `obplugin-color-slot obplugin-color-slot--${mode}`,
        });
        slot.createSpan({
          cls: "obplugin-color-label",
          text: mode === "light" ? label("Light") : label("Dark"),
        });
        const swatches = [fallback, ...(isValidSavedColor(saved) ? [saved] : [])]
          .filter(isValidColor);
        const picker = createSwatch(slot, initial, {
          opacity: Boolean(themed.opacity),
          swatches,
          onSave: (hex) => store.set(sectionId, key, hex),
        });
        const reset = slot.createEl("button", {
          cls: "obplugin-reset-btn clickable-icon",
          attr: { type: "button" },
        });
        setIcon(reset, "reset");
        attachTooltip(reset, label("Restore default"));
        reset.addEventListener("click", () => {
          picker.setColor(fallback);
          store.clear(sectionId, key);
        });
      }
      break;
    }

    default:
      row.settingEl.remove();
      break;
  }
}

function sanitizeVariableText(value: string): string {
  return value === "" ? '""' : value.replace(/[;<>]/g, "");
}
