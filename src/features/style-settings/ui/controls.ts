/** 自研样式设置控件：每种 @settings 类型对应一个 Obsidian Setting 行。 */
import { Component, MarkdownRenderer, Setting, debounce, setIcon } from "obsidian";
import Pickr from "@simonwep/pickr";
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

const markdownHost = new Component();

export interface ControlHost {
  store: StyleSettingsStore;
  getCSSVar(id: string): CssVarValues;
  /** 紧凑模式：描述与默认值收进标题旁的 ⓘ 图标悬浮提示，不再占整行 */
  compact?: boolean;
}

function addReset(settingEl: Setting, onReset: () => void): void {
  settingEl.addExtraButton((button) => {
    button.setIcon("reset");
    button.setTooltip(label("Restore default"));
    button.onClick(onReset);
  });
}

interface DefaultEntry {
  label: string;
  value: string;
}

/**
 * 描述 / 默认值的统一出口。
 * 紧凑模式只渲染一个 ⓘ 图标 + 原生 title 提示（不用 aria-label，避免 Obsidian
 * 自己再生成一层会残留的 tooltip）；普通模式保留上游的小字排版。
 */
function applyDescription(
  row: Setting,
  description: string | undefined,
  defaults: DefaultEntry[],
  compact: boolean,
): void {
  const lines = [description?.trim(), ...defaults.map((d) => `${d.label}: ${d.value}`)]
    .filter((line): line is string => Boolean(line));
  if (!lines.length) return;

  if (compact) {
    const info = row.nameEl.createSpan({
      cls: "obplugin-setting-info",
      attr: { title: lines.join("\n") },
    });
    setIcon(info, "info");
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

function optionEntries(options: Array<string | SelectOption>): Array<[string, string]> {
  return options.map((option) =>
    typeof option === "string" ? [option, option] : [option.value, option.label],
  );
}

function createPicker(
  anchor: HTMLElement,
  container: HTMLElement,
  color: string,
  opacity: boolean,
  swatches: string[],
  onSave: (hex: string, instance: Pickr, anchor: HTMLElement) => void,
): Pickr {
  const picker = Pickr.create({
    el: anchor,
    container,
    theme: "nano",
    swatches,
    lockOpacity: !opacity,
    default: color,
    position: "left-middle",
    components: {
      preview: true,
      hue: true,
      opacity: !!opacity,
      interaction: { hex: true, rgba: true, hsla: true, input: true, cancel: true, save: true },
    },
  });
  picker.on("save", (value: Pickr.HSVaColor | null, instance: Pickr) => {
    const hex = value?.toHEXA().toString() ?? "";
    if (!isValidSavedColor(hex)) return;
    onSave(hex, instance, anchor);
  });
  picker.on("cancel", (instance: Pickr) => instance.hide());
  picker.on("show", () => {
    const win = anchor.ownerDocument.defaultView ?? window;
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
      const root = picker.getRoot() as unknown as { interaction?: { result?: HTMLInputElement } };
      root.interaction?.result?.select();
    }));
  });
  return picker;
}

/** 懒加载取色器：先只画一个色块，点击时才真正创建 Pickr。 */
interface LazyPicker {
  /** 程序化设置颜色（还原默认值用）；未创建实例时只更新内部值 */
  setColor(color: string): void;
}

/**
 * 主题动辄上百个颜色项，全量 `Pickr.create()` 会让弹窗打开时卡住一两秒 —— 每个
 * 实例都要建一整棵取色面板 DOM。这里先渲染一个纯 CSS 色块（微秒级），等用户
 * 真去点它的时候才创建 Pickr 并展开。
 */
function createLazyPicker(
  anchor: HTMLElement,
  container: HTMLElement,
  initial: string,
  opacity: boolean,
  swatches: string[],
  onSave: (hex: string, instance: Pickr, target: HTMLElement) => void,
): LazyPicker {
  let color = initial;
  let picker: Pickr | null = null;

  anchor.addClass("pickr");
  anchor.style.setProperty("--pcr-color", color);
  anchor.createEl("button", {
    cls: "pcr-button",
    attr: { type: "button", title: label("Pick color") },
  });

  anchor.addEventListener("click", (event) => {
    if (picker) return; // 已经创建：交给 Pickr 自己的显隐逻辑
    event.preventDefault();
    picker = createPicker(anchor, container, color, opacity, swatches, (hex, instance, target) => {
      color = hex;
      onSave(hex, instance, target);
    });
    const win = anchor.ownerDocument.defaultView ?? window;
    win.requestAnimationFrame(() => picker?.show());
  });

  return {
    setColor: (next: string): void => {
      color = next;
      if (picker) picker.setColor(next);
      else anchor.style.setProperty("--pcr-color", next);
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
      addReset(row, () => {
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
      let dropdown: ReturnType<Parameters<Setting["addDropdown"]>[0]> | null = null;
      row.addDropdown((component) => {
        dropdown = component;
        if (select.allowEmpty) component.addOption("none", "");
        for (const [value, text] of optionEntries(select.options ?? [])) {
          component.addOption(value, text);
        }
        const current = store.get(sectionId, setting.id);
        component.setValue(
          typeof current === "string" ? current : select.default ?? "none",
        );
        component.onChange((next) => store.set(sectionId, setting.id, next));
      });
      addReset(row, () => {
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
      addReset(row, () => {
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
      addReset(row, () => {
        slider?.setValue(sliderSetting.default);
        store.clear(sectionId, setting.id);
      });
      break;
    }

    case SettingType.VARIABLE_SELECT: {
      const select = setting as VariableSelect;
      applyDescription(row, description, defaultEntry(select.default), compact);
      let dropdown: ReturnType<Parameters<Setting["addDropdown"]>[0]> | null = null;
      row.addDropdown((component) => {
        dropdown = component;
        for (const [value, text] of optionEntries(select.options ?? [])) {
          component.addOption(value, text);
        }
        const value = store.get(sectionId, setting.id);
        component.setValue(typeof value === "string" ? value : select.default);
        component.onChange((next) => store.set(sectionId, setting.id, next));
      });
      addReset(row, () => {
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
      const anchor = row.controlEl.createDiv({ cls: "picker" });
      const saved = store.get(sectionId, setting.id);
      const initial = isValidSavedColor(saved) ? saved : fallback;
      const swatches = isValidColor(fallback) ? [fallback] : [];
      if (isValidSavedColor(saved)) swatches.push(saved);
      const picker = createLazyPicker(anchor, parent, initial, Boolean(color.opacity), swatches,
        (hex, instance, target) => {
          store.set(sectionId, setting.id, hex);
          instance.hide();
          instance.addSwatch(hex);
          target.style.setProperty("--pcr-color", hex);
        });
      addReset(row, () => {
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
      const wrapper = row.controlEl.createDiv({ cls: "themed-color-wrapper" });
      for (const mode of ["light", "dark"] as const) {
        const key = `${setting.id}@@${mode}`;
        const defaultColor = themed[`default-${mode}`];
        const saved = store.get(sectionId, key);
        const initial = isValidSavedColor(saved) ? saved : defaultColor;
        const themeWrapper = wrapper.createDiv({ cls: `theme-${mode}` });
        const anchor = themeWrapper.createDiv({ cls: "picker" });
        const picker = createLazyPicker(anchor, parent, initial, Boolean(themed.opacity),
          [defaultColor, ...(isValidSavedColor(saved) ? [saved] : [])],
          (hex, instance, target) => {
            store.set(sectionId, key, hex);
            instance.hide();
            instance.addSwatch(hex);
            target.style.setProperty("--pcr-color", hex);
          });
        const reset = themeWrapper.createDiv({ cls: "pickr-reset", attr: { role: "button", tabindex: "0" } });
        setIcon(reset, "reset");
        reset.setAttribute("title", label("Restore default"));
        reset.addEventListener("click", () => {
          picker.setColor(defaultColor);
          store.clear(sectionId, key);
        });
        reset.addEventListener("keydown", (event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          picker.setColor(defaultColor);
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
