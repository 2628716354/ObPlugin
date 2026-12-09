/**
 * 解析 CSS 里的 `@settings` 注释块。
 *
 * 协议是公开的社区约定（CSS 注释里包 YAML），这里自行实现解析与宽容校验：
 * 单个控件写错只产生警告并跳过该控件，不影响同片段的其它配置。
 * 不依赖 obsidian / DOM，方便单测。
 */
import yaml from "js-yaml";
import type {
  ColorAltFormat,
  ColorFormat,
  ParsedStyleSettings,
  StyleOption,
  StyleParseWarning,
  StyleSettingDef,
  StyleSettingType,
} from "./types";

const SETTINGS_BLOCK = /\/\*\s*@settings\s*([\s\S]*?)\*\//g;
const VALID_TYPES: StyleSettingType[] = [
  "heading",
  "info-text",
  "class-toggle",
  "class-select",
  "variable-text",
  "variable-number",
  "variable-number-slider",
  "variable-select",
  "variable-color",
  "variable-themed-color",
  "color-gradient",
];
const COLOR_FORMATS: ColorFormat[] = [
  "hex",
  "rgb",
  "rgb-values",
  "rgb-split",
  "hsl",
  "hsl-values",
  "hsl-split",
  "hsl-split-decimal",
];

type Dict = Record<string, unknown>;

function record(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Dict)
    : {};
}

function str(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

function num(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function defaultValue(value: unknown): string | number | boolean {
  if (typeof value === "boolean" || typeof value === "number") return value;
  return str(value);
}

/** 配置项：既支持 `- Roboto`，也支持 `- label: ... / value: ...` */
function parseOptions(value: unknown): StyleOption[] {
  if (!Array.isArray(value)) return [];
  const options: StyleOption[] = [];
  for (const item of value) {
    if (typeof item === "string" || typeof item === "number") {
      options.push({ label: String(item), value: String(item) });
      continue;
    }
    const row = record(item);
    const optionValue = str(row.value ?? row.id);
    if (!optionValue) continue;
    options.push({ label: str(row.label, optionValue), value: optionValue });
  }
  return options;
}

function parseAltFormats(value: unknown): ColorAltFormat[] {
  if (!Array.isArray(value)) return [];
  const result: ColorAltFormat[] = [];
  for (const item of value) {
    const row = record(item);
    const id = str(row.id).trim();
    const format = str(row.format) as ColorFormat;
    if (!id || !COLOR_FORMATS.includes(format)) continue;
    result.push({ id, format });
  }
  return result;
}

/** 收集 `title.zh` / `description.de` 这类本地化字段；语言键完全按片段里写的存 */
function localized(raw: Dict, key: "title" | "description"): Record<string, string> {
  const result: Record<string, string> = {};
  const prefix = `${key}.`;
  for (const [name, value] of Object.entries(raw)) {
    if (name.startsWith(prefix) && name.length > prefix.length) {
      result[name.slice(prefix.length)] = str(value);
    }
  }
  return result;
}

function normalizeSetting(raw: unknown): StyleSettingDef | null {
  const data = record(raw);
  const id = str(data.id).trim();
  const title = str(data.title).trim();
  const type = str(data.type).trim() as StyleSettingType;
  if (!id || !title || !VALID_TYPES.includes(type)) return null;

  const format = str(data.format);
  return {
    id,
    title,
    description: str(data.description),
    type,
    level: Math.min(6, Math.max(1, Math.round(num(data.level, 3)))),
    collapsed: bool(data.collapsed),
    markdown: bool(data.markdown),
    addCommand: bool(data.addCommand),
    allowEmpty: bool(data.allowEmpty),
    defaultValue: defaultValue(data.default),
    defaultLight: str(data["default-light"], str(data.default)),
    defaultDark: str(data["default-dark"], str(data.default)),
    options: parseOptions(data.options),
    format,
    quotes: bool(data.quotes),
    min: num(data.min, 0),
    max: num(data.max, 100),
    step: num(data.step, 1),
    opacity: bool(data.opacity),
    altFormats: parseAltFormats(data["alt-format"]),
    from: str(data.from),
    to: str(data.to),
    gradientStep: num(data.step, 10),
    pad: num(data.pad, 0),
    titles: localized(data, "title"),
    descriptions: localized(data, "description"),
  };
}

/** 取当前语言下的标题 / 描述：`zh` 未命中时退回 `zh-CN` 的前缀，再退回原文 */
export function localizedText(
  values: Record<string, string>,
  fallback: string,
  lang: string,
): string {
  const wanted = lang.trim();
  if (wanted && values[wanted]) return values[wanted];
  const base = wanted.split("-")[0];
  const hit = Object.entries(values).find(([key]) => key.split("-")[0] === base);
  return hit?.[1] || fallback;
}

/** 从一个 CSS 文本里抽出所有 `@settings` 块 */
export function extractStyleSettingBlocks(css: string): { yaml: string; index: number }[] {
  const blocks: { yaml: string; index: number }[] = [];
  SETTINGS_BLOCK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SETTINGS_BLOCK.exec(css)) !== null) {
    blocks.push({ yaml: match[1], index: match.index });
  }
  return blocks;
}

/**
 * 解析单个 CSS 源（片段 / 主题 / 插件样式）里的全部配置。
 * YAML 语法错误、缺字段、类型不认识都变成警告，不抛异常打断整个面板。
 */
export function parseStyleSettings(
  css: string,
  source = "CSS",
): { configs: ParsedStyleSettings[]; warnings: StyleParseWarning[] } {
  const configs: ParsedStyleSettings[] = [];
  const warnings: StyleParseWarning[] = [];

  for (const block of extractStyleSettingBlocks(css)) {
    let doc: unknown;
    try {
      doc = yaml.load(block.yaml.replace(/\t/g, "    "));
    } catch (error) {
      warnings.push({
        source,
        message: `YAML 解析失败：${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const raw = record(doc);
    const name = str(raw.name).trim();
    const id = str(raw.id).trim();
    if (!name || !id) {
      warnings.push({ source, message: "@settings 块缺少 name 或 id，已跳过" });
      continue;
    }
    if (!Array.isArray(raw.settings)) {
      warnings.push({ source, message: `配置「${name}」缺少 settings 列表，已跳过` });
      continue;
    }

    const seen = new Set<string>();
    const settings: StyleSettingDef[] = [];
    for (const item of raw.settings) {
      const normalized = normalizeSetting(item);
      if (!normalized) {
        warnings.push({ source, message: `配置「${name}」有控件缺少 id/title/type 或类型不支持` });
        continue;
      }
      if (seen.has(normalized.id)) {
        warnings.push({ source, message: `配置「${name}」里 id「${normalized.id}」重复，已忽略后一个` });
        continue;
      }
      seen.add(normalized.id);
      settings.push(normalized);
      if (["variable-color", "variable-themed-color"].includes(normalized.type)) {
        const format = normalized.format as ColorFormat;
        if (!COLOR_FORMATS.includes(format)) {
          warnings.push({
            source,
            message: `「${normalized.title}」的颜色格式「${normalized.format}」不支持，已按 hex 处理`,
          });
          normalized.format = "hex";
        }
      }
      if (normalized.type === "class-select" && !normalized.allowEmpty && !str(normalized.defaultValue)) {
        warnings.push({ source, message: `「${normalized.title}」未设 default 且 allowEmpty 为 false` });
      }
      if (
        ["variable-select", "class-select"].includes(normalized.type) &&
        normalized.options.length === 0
      ) {
        warnings.push({ source, message: `「${normalized.title}」缺少 options，界面将显示为空` });
      }
    }

    configs.push({ name, id, source, settings });
  }

  return { configs, warnings };
}

/** 多个 CSS 源合并解析；相同配置 id 自动加序号，避免持久化键互相覆盖 */
export function parseStyleSettingsSources(
  sources: { css: string; name: string }[],
): { configs: ParsedStyleSettings[]; warnings: StyleParseWarning[] } {
  const configs: ParsedStyleSettings[] = [];
  const warnings: StyleParseWarning[] = [];
  const usedIds = new Set<string>();

  for (const source of sources) {
    const parsed = parseStyleSettings(source.css, source.name);
    warnings.push(...parsed.warnings);
    for (const config of parsed.configs) {
      let id = config.id;
      let suffix = 2;
      while (usedIds.has(id)) id = `${config.id}-${suffix++}`;
      usedIds.add(id);
      configs.push({ ...config, id });
    }
  }
  return { configs, warnings };
}
