/**
 * Style Settings 兼容功能的数据模型（纯类型，不依赖 obsidian / DOM）。
 *
 * 协议来源是社区公开约定：CSS 片段里用 `/* @settings ... *\/` 包一段 YAML，
 * 声明若干控件；插件解析后让用户调整，再把结果写成 CSS 变量或 body class。
 * 这里只描述数据本身，解析 / 校验 / 应用分别放在同目录的其它模块。
 */

/** 支持的控件类型；未识别的类型会作为警告跳过，不影响其它配置 */
export type StyleSettingType =
  | "heading"
  | "info-text"
  | "class-toggle"
  | "class-select"
  | "variable-text"
  | "variable-number"
  | "variable-number-slider"
  | "variable-select"
  | "variable-color"
  | "variable-themed-color"
  | "color-gradient";

/** 颜色输出格式，见 README 的 8 种 formatting options */
export type ColorFormat =
  | "hex"
  | "rgb"
  | "rgb-values"
  | "rgb-split"
  | "hsl"
  | "hsl-values"
  | "hsl-split"
  | "hsl-split-decimal";

export interface StyleOption {
  label: string;
  value: string;
}

export interface ColorAltFormat {
  id: string;
  format: ColorFormat;
}

/** 单个控件定义（已规整，所有字段都有安全默认值） */
export interface StyleSettingDef {
  id: string;
  title: string;
  description: string;
  type: StyleSettingType;
  /** heading 层级 1~6 */
  level: number;
  /** heading 默认折叠 */
  collapsed: boolean;
  /** info-text 的 description 是否按 Markdown 渲染 */
  markdown: boolean;
  /** class-toggle 是否注册可绑定快捷键的命令 */
  addCommand: boolean;
  /** class-select 是否允许空值 */
  allowEmpty: boolean;
  /** 默认值（文本/数字/布尔/颜色） */
  defaultValue: string | number | boolean;
  /** 双主题颜色的亮色 / 暗色默认值 */
  defaultLight: string;
  defaultDark: string;
  options: StyleOption[];
  /** 数字后缀（px / rem / % …）与颜色输出格式共用该字段 */
  format: string;
  /** variable-text 是否给输出加单引号 */
  quotes: boolean;
  min: number;
  max: number;
  step: number;
  opacity: boolean;
  altFormats: ColorAltFormat[];
  /** color-gradient 的起止变量 id、步长与编号补零位数 */
  from: string;
  to: string;
  gradientStep: number;
  pad: number;
  /** 多语言标题 / 描述，键如 zh / zh-TW / en */
  titles: Record<string, string>;
  descriptions: Record<string, string>;
}

/** 一段 `@settings` 配置（通常对应一个 CSS 片段或主题） */
export interface ParsedStyleSettings {
  /** 配置名，展示为分组标题 */
  name: string;
  /** 配置 id，用于持久化键前缀，重名时按出现顺序加序号 */
  id: string;
  /** 来源 CSS 的名字，仅用于报错定位 */
  source: string;
  settings: StyleSettingDef[];
}

export interface StyleParseWarning {
  source: string;
  message: string;
}

/** 用户调整后的值：`配置id/控件id` → 值；双主题颜色用 `/light`、`/dark` 后缀 */
export type StyleSettingValues = Record<string, string | number | boolean>;

/** 应用计划：普通变量直接写 body.style，双主题变量单独写到 <style> 里 */
export interface StyleApplyPlan {
  variables: Record<string, string>;
  themed: { light: Record<string, string>; dark: Record<string, string> };
  classes: string[];
}
