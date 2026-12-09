/** 自研样式设置内核的数据结构：只描述主题作者暴露的 @settings 语义，不含任何 UI / Obsidian 依赖。 */

export const SettingType = {
  HEADING: "heading",
  INFO_TEXT: "info-text",
  CLASS_TOGGLE: "class-toggle",
  CLASS_SELECT: "class-select",
  VARIABLE_TEXT: "variable-text",
  VARIABLE_NUMBER: "variable-number",
  VARIABLE_NUMBER_SLIDER: "variable-number-slider",
  VARIABLE_SELECT: "variable-select",
  VARIABLE_COLOR: "variable-color",
  VARIABLE_THEMED_COLOR: "variable-themed-color",
  COLOR_GRADIENT: "color-gradient",
} as const;

export type SettingTypeValue = (typeof SettingType)[keyof typeof SettingType];

export interface SettingMeta {
  id: string;
  type: SettingTypeValue;
  title: string;
  description?: string;
  /** 国际化标题/描述：`title.zh` / `description.en` 等 */
  [key: `title.${string}`]: string | undefined;
  [key: `description.${string}`]: string | undefined;
}

export interface Heading extends SettingMeta {
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  collapsed?: boolean;
  resetFn?: () => void;
}

export interface InfoText extends SettingMeta {
  markdown?: boolean;
}

export interface ClassToggle extends SettingMeta {
  default?: boolean;
  addCommand?: boolean;
}

export interface SelectOption {
  label: string;
  value: string;
}

export interface ClassSelect extends SettingMeta {
  default?: string;
  allowEmpty: boolean;
  options: Array<string | SelectOption>;
}

/** 兼容旧测试与主题文档里的类型名 */
export type ClassMultiToggle = ClassSelect;

export interface VariableText extends SettingMeta {
  default: string;
  quotes?: boolean;
}

export interface VariableNumber extends SettingMeta {
  default: number;
  format?: string;
}

export interface VariableNumberSlider extends SettingMeta {
  default: number;
  min: number;
  max: number;
  step: number;
  format?: string;
}

export interface VariableSelect extends SettingMeta {
  default: string;
  options: Array<string | SelectOption>;
  quotes?: boolean;
}

export type ColorFormat =
  | "hsl"
  | "hsl-values"
  | "hsl-split"
  | "hsl-split-decimal"
  | "rgb"
  | "rgb-values"
  | "rgb-split"
  | "hex";

export interface AltColorFormat {
  id: string;
  format: ColorFormat;
}

export interface VariableColor extends SettingMeta {
  default?: string;
  format: ColorFormat;
  "alt-format"?: AltColorFormat[];
  opacity?: boolean;
}

export interface VariableThemedColor extends SettingMeta {
  "default-light": string;
  "default-dark": string;
  format: ColorFormat;
  "alt-format"?: AltColorFormat[];
  opacity?: boolean;
}

export interface ColorGradient extends SettingMeta {
  from: string;
  to: string;
  format: "hsl" | "rgb" | "hex";
  pad?: number;
  step: number;
}

export type StyleSetting =
  | Heading
  | InfoText
  | ClassToggle
  | ClassSelect
  | VariableText
  | VariableNumber
  | VariableNumberSlider
  | VariableSelect
  | VariableColor
  | VariableThemedColor
  | ColorGradient;

export interface StyleSection {
  name: string;
  id: string;
  collapsed: boolean;
  settings: StyleSetting[];
}

/** 兼容旧测试与主题文档里的类型名 */
export type ParsedCSSSettings = StyleSection;
export type CSSSetting = StyleSetting;

export type SettingValue = string | number | boolean;
export type SettingValues = Record<string, SettingValue>;

export interface StyleIssue {
  name: string;
  message: string;
  severity?: "error" | "warning";
}

export interface ValidationWarning {
  code: string;
  message: string;
  settingId?: string;
}

export interface ValidationResult {
  setting: StyleSetting;
  warnings: ValidationWarning[];
}
