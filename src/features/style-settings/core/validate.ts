/**
 * @settings 配置校验与归一化。
 *
 * 主题作者写出的 YAML 经常缺字段或写错范围，这里一律「修正 + 告警」而不是拒绝整块，
 * 保证面板仍能显示；真正的 YAML 语法错误在解析层作为 error 单独上报。
 */
import { SettingType } from "./types";
export type { ValidationResult, ValidationWarning } from "./types";

import type {
  ClassSelect,
  ClassToggle,
  ColorFormat,
  ColorGradient,
  Heading,
  SettingMeta,
  StyleSetting,
  ValidationResult,
  ValidationWarning,
  VariableColor,
  VariableNumber,
  VariableNumberSlider,
  VariableSelect,
  VariableText,
  VariableThemedColor,
} from "./types";

const COLOR_FORMATS = new Set<ColorFormat>([
  "hex",
  "hsl",
  "hsl-values",
  "hsl-split",
  "hsl-split-decimal",
  "rgb",
  "rgb-values",
  "rgb-split",
]);
const GRADIENT_FORMATS = new Set<ColorGradient["format"]>(["hex", "hsl", "rgb"]);

export function isColorLike(value: unknown): value is string {
  return typeof value === "string" && /^(#|rgb|hsl)/i.test(value);
}

function optionValues(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  return options.map((option) =>
    typeof option === "string" ? option : String((option as { value?: unknown })?.value ?? ""),
  );
}

function warn(
  warnings: ValidationWarning[],
  code: string,
  message: string,
  settingId: string,
): void {
  warnings.push({ code, message, settingId });
}

function normalizeColorFormat(
  raw: unknown,
  warnings: ValidationWarning[],
  id: string,
  label: string,
): ColorFormat {
  if (raw === undefined) {
    warn(warnings, "MISSING_COLOR_FORMAT", `${label} color format is missing; defaulting to hex.`, id);
    return "hex";
  }
  if (typeof raw === "string" && COLOR_FORMATS.has(raw as ColorFormat)) return raw as ColorFormat;
  warn(warnings, "UNSUPPORTED_COLOR_FORMAT", `${label} color format is unsupported; defaulting to hex.`, id);
  return "hex";
}

/** 对单个设置项做「宽容修正」：返回修正后的对象与逐条告警。 */
export function validateSetting(input: StyleSetting): ValidationResult {
  const warnings: ValidationWarning[] = [];
  const source = input as SettingMeta;
  const id = source.id ?? "";
  // 保持输入对象不被改动，调用方可以安全复用解析结果
  const result = { ...input } as StyleSetting;

  switch (source.type) {
    case SettingType.HEADING: {
      const heading = result as Heading;
      const level = heading.level;
      if (!Number.isInteger(level) || level < 1 || level > 6) {
        const rounded = typeof level === "number" ? Math.round(level) : 1;
        heading.level = Math.min(6, Math.max(1, rounded)) as Heading["level"];
        warn(warnings, "INVALID_HEADING_LEVEL", "Heading level must be an integer between 1 and 6.", id);
      }
      break;
    }

    case SettingType.CLASS_TOGGLE: {
      const toggle = result as ClassToggle;
      if (toggle.default !== undefined && typeof toggle.default !== "boolean") {
        toggle.default = false;
        warn(warnings, "INVALID_DEFAULT", "Class toggle default must be a boolean.", id);
      }
      break;
    }

    case SettingType.CLASS_SELECT: {
      const select = result as ClassSelect;
      const originalDefault = (input as ClassSelect).default;
      if (select.allowEmpty === undefined) {
        select.allowEmpty = false;
        warn(warnings, "MISSING_ALLOW_EMPTY", "Class select allowEmpty is missing; defaulting to false.", id);
      }
      if (originalDefault !== undefined && !optionValues(select.options).includes(originalDefault)) {
        warn(warnings, "INVALID_DEFAULT", "Class select default is not in the options list.", id);
      }
      break;
    }

    case SettingType.VARIABLE_TEXT: {
      const text = result as VariableText;
      if (text.default === undefined) {
        text.default = "";
        warn(warnings, "MISSING_DEFAULT", "Variable text default is missing; defaulting to an empty string.", id);
      }
      break;
    }

    case SettingType.VARIABLE_NUMBER: {
      const number = result as VariableNumber;
      if (number.default === undefined || typeof number.default !== "number") {
        number.default = 0;
        warn(warnings, "MISSING_DEFAULT", "Variable number default is missing or invalid; defaulting to 0.", id);
      }
      break;
    }

    case SettingType.VARIABLE_NUMBER_SLIDER: {
      const slider = result as VariableNumberSlider;
      if (
        slider.default === undefined ||
        slider.min === undefined ||
        slider.max === undefined ||
        slider.step === undefined
      ) {
        slider.default = slider.default ?? 0;
        slider.min = slider.min ?? 0;
        slider.max = slider.max ?? 100;
        slider.step = slider.step ?? 1;
        warn(warnings, "MISSING_SLIDER_FIELDS", "Slider fields are missing; default values have been applied.", id);
      }
      if (slider.min > slider.max) {
        const min = slider.min;
        slider.min = slider.max;
        slider.max = min;
        warn(warnings, "INVALID_SLIDER_RANGE", "Slider min was greater than max; values were swapped.", id);
      }
      if (slider.step <= 0) {
        slider.step = 1;
        warn(warnings, "INVALID_SLIDER_STEP", "Slider step must be greater than 0; defaulting to 1.", id);
      }
      if (slider.default < slider.min) {
        slider.default = slider.min;
        warn(warnings, "INVALID_SLIDER_DEFAULT", "Slider default was below min and has been clamped.", id);
      }
      if (slider.default > slider.max) {
        slider.default = slider.max;
        warn(warnings, "INVALID_SLIDER_DEFAULT", "Slider default was above max and has been clamped.", id);
      }
      break;
    }

    case SettingType.VARIABLE_COLOR: {
      const color = result as VariableColor;
      color.format = normalizeColorFormat(color.format, warnings, id, "Variable color");
      if (color.default !== undefined && !isColorLike(color.default)) {
        warn(warnings, "INVALID_DEFAULT", "Variable color default is not a valid color.", id);
      }
      break;
    }

    case SettingType.VARIABLE_THEMED_COLOR: {
      const themed = result as VariableThemedColor;
      themed.format = normalizeColorFormat(themed.format, warnings, id, "Themed color");
      if (themed["default-light"] === undefined) {
        themed["default-light"] = "#000000";
        warn(warnings, "MISSING_THEMED_COLOR_FIELDS", "Themed color default-light is missing; defaulting to #000000.", id);
      }
      if (themed["default-dark"] === undefined) {
        themed["default-dark"] = "#000000";
        warn(warnings, "MISSING_THEMED_COLOR_FIELDS", "Themed color default-dark is missing; defaulting to #000000.", id);
      }
      if (!isColorLike(themed["default-light"])) {
        warn(warnings, "INVALID_DEFAULT", "Themed color default-light is not a valid color.", id);
      }
      if (!isColorLike(themed["default-dark"])) {
        warn(warnings, "INVALID_DEFAULT", "Themed color default-dark is not a valid color.", id);
      }
      break;
    }

    case SettingType.VARIABLE_SELECT: {
      const select = result as VariableSelect;
      const originalDefault = (input as VariableSelect).default;
      if (select.default === undefined) {
        select.default = "";
        warn(warnings, "MISSING_DEFAULT", "Variable select default is missing; defaulting to an empty string.", id);
      }
      if (originalDefault !== undefined && !optionValues(select.options).includes(originalDefault)) {
        warn(warnings, "INVALID_DEFAULT", "Variable select default is not in the options list.", id);
      }
      break;
    }

    case SettingType.COLOR_GRADIENT: {
      const gradient = result as ColorGradient;
      if (
        gradient.from === undefined ||
        gradient.to === undefined ||
        gradient.format === undefined ||
        gradient.step === undefined
      ) {
        gradient.from = gradient.from ?? "";
        gradient.to = gradient.to ?? "";
        gradient.format = gradient.format ?? "hex";
        gradient.step = gradient.step ?? 1;
        warn(warnings, "MISSING_GRADIENT_FIELDS", "Gradient fields are missing; defaults have been applied.", id);
      }
      if (!GRADIENT_FORMATS.has(gradient.format)) {
        gradient.format = "hex";
        warn(warnings, "UNSUPPORTED_GRADIENT_FORMAT", "Gradient format is unsupported; defaulting to hex.", id);
      }
      if (gradient.step <= 0) {
        gradient.step = 1;
        warn(warnings, "INVALID_GRADIENT_STEP", "Gradient step must be greater than 0; defaulting to 1.", id);
      }
      break;
    }

    default:
      // 未知类型原样保留，兼容未来主题作者添加的新控件
      break;
  }

  return { setting: result, warnings };
}

/** 兼容旧调用的命名 */
export const validateAndNormalizeSetting = validateSetting;
