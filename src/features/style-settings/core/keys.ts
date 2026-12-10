/**
 * 「当前主题有哪些 key」清单：给外部 AI 生成配色方案用的纯文本。
 *
 * 用户的痛点：主题一升级，@settings 里的 id / 选项就变了，之前让 AI 生成的配色
 * JSON 里全是旧 key，粘回来一半不生效。这里把**当前实际解析出来的**设置项导出成
 * 一段文本：包含存储键格式（`分类@@设置`）、类型、标题、可选值、当前值，并在开头
 * 附上给 AI 的输出格式要求。用户整段复制贴给 AI，AI 就能只产出真实存在的 key。
 *
 * 纯逻辑：不依赖 obsidian，`locale` 里的 localizedTitle 只用 localStorage。
 */
import { localizedTitle } from "./locale";
import { isSchemeSelector } from "./schemes";
import { SettingType } from "./types";
import type { SettingValue, SettingValues, StyleSection, StyleSetting } from "./types";

/** 标题 / 说明这类只用于排版的项不产生键，不导出 */
const SKIP_TYPES = new Set<string>([SettingType.HEADING, SettingType.INFO_TEXT]);

/** 单个下拉最多列多少个可选值：几百项的列表会把整段文本撑爆 */
const MAX_OPTIONS = 40;

interface KeyOption {
  label: string;
  value: string;
}

export interface ThemeKeyEntry {
  /** 实际存储键：`分类ID@@设置ID`（双色变量是 `分类@@设置@@light` / `@@dark`） */
  key: string;
  sectionId: string;
  sectionName: string;
  type: string;
  title: string;
  /** 已保存的值；没有就用主题默认值 */
  current?: SettingValue;
  /** current 是用户保存的值（true）还是主题默认值（false），清单里区分「当前 / 默认」 */
  explicit?: boolean;
  options: KeyOption[];
  /** 该下拉一共有多少个可选值（用于提示被截断） */
  optionCount?: number;
  range?: { min: number; max: number; step: number };
  format?: string;
  /** 是不是「整体配色」下拉 */
  scheme?: boolean;
}

/** union 类型读额外字段：走 unknown 中转，避免每个分支都写一遍具体接口 */
function rawOf(setting: StyleSetting): Record<string, unknown> {
  return setting as unknown as Record<string, unknown>;
}

function metaOptions(setting: StyleSetting): { options: KeyOption[]; count: number } {
  const raw = rawOf(setting).options;
  if (!Array.isArray(raw)) return { options: [], count: 0 };
  const options: KeyOption[] = [];
  for (const item of raw) {
    // 主题常把分组标题写成 `value: null` 的选项，选中会写入 "null"，必须跳过
    if (typeof item === "string") {
      if (item.trim()) options.push({ label: item, value: item });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const record = item as { label?: unknown; value?: unknown };
    if (typeof record.value !== "string" || !record.value) continue;
    const text = typeof record.label === "string" && record.label ? record.label : record.value;
    options.push({ label: text, value: record.value });
  }
  return { options, count: options.length };
}

function defaultOf(setting: StyleSetting): SettingValue | undefined {
  const value = rawOf(setting).default;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return undefined;
}

function rangeOf(setting: StyleSetting): ThemeKeyEntry["range"] {
  if (setting.type !== SettingType.VARIABLE_NUMBER_SLIDER) return undefined;
  const raw = rawOf(setting);
  const min = raw.min;
  const max = raw.max;
  const step = raw.step;
  if (typeof min !== "number" || typeof max !== "number") return undefined;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
  return {
    min,
    max,
    step: typeof step === "number" && Number.isFinite(step) && step > 0 ? step : 1,
  };
}

function formatOf(setting: StyleSetting): string | undefined {
  if (
    setting.type !== SettingType.VARIABLE_COLOR &&
    setting.type !== SettingType.VARIABLE_THEMED_COLOR
  ) {
    return undefined;
  }
  const format = rawOf(setting).format;
  return typeof format === "string" ? format : undefined;
}

/** 当前主题的全部可配置键，按分类 / 声明顺序排列 */
export function collectThemeKeys(
  sections: readonly StyleSection[],
  values: SettingValues,
): ThemeKeyEntry[] {
  const entries: ThemeKeyEntry[] = [];
  for (const section of sections) {
    const sectionName = section.name || section.id;
    for (const setting of section.settings) {
      if (SKIP_TYPES.has(setting.type)) continue;
      const base = `${section.id}@@${setting.id}`;
      const title = localizedTitle(setting) || setting.id;
      const format = formatOf(setting);
      const range = rangeOf(setting);
      const shared = {
        sectionId: section.id,
        sectionName,
        type: setting.type as string,
        title,
        ...(format ? { format } : {}),
        ...(range ? { range } : {}),
      };

      if (setting.type === SettingType.VARIABLE_THEMED_COLOR) {
        // 双色项一个设置对应两个键，浅色 / 深色分开存
        for (const mode of ["light", "dark"] as const) {
          const fallback = rawOf(setting)[`default-${mode}`];
          entries.push({
            ...shared,
            key: `${base}@@${mode}`,
            title: `${title}（${mode === "light" ? "浅色" : "深色"}）`,
            current:
              values[`${base}@@${mode}`] ??
              (typeof fallback === "string" ? fallback : undefined),
            ...(values[`${base}@@${mode}`] !== undefined ? { explicit: true } : {}),
            options: [],
          });
        }
        continue;
      }

      const { options, count } = metaOptions(setting);
      entries.push({
        ...shared,
        key: base,
        current: values[base] ?? defaultOf(setting),
        ...(values[base] !== undefined ? { explicit: true } : {}),
        options: options.slice(0, MAX_OPTIONS),
        ...(count > MAX_OPTIONS ? { optionCount: count } : {}),
        ...(isSchemeSelector(setting) ? { scheme: true } : {}),
      });
    }
  }
  return entries;
}

function optionText(entry: ThemeKeyEntry): string {
  if (!entry.options.length) {
    return entry.optionCount && entry.optionCount > 0
      ? `可选：共 ${entry.optionCount} 项（太多，已省略）`
      : "";
  }
  const parts = entry.options.map((option) =>
    option.label === option.value ? option.value : `${option.value}=${option.label}`,
  );
  const hidden = (entry.optionCount ?? entry.options.length) - entry.options.length;
  return `可选：${parts.join(" | ")}${hidden > 0 ? ` …另 ${hidden} 项` : ""}`;
}

function lineOf(entry: ThemeKeyEntry): string {
  const bits = [`- \`${entry.key}\``, `[${entry.type}]`, entry.title];
  if (entry.scheme) bits.push("（整体配色下拉）");
  if (entry.current !== undefined) {
    bits.push(`${entry.explicit ? "当前" : "默认"}：${String(entry.current)}`);
  }
  const options = optionText(entry);
  if (options) bits.push(options);
  if (entry.range) {
    bits.push(`范围：${entry.range.min}~${entry.range.max}，步长 ${entry.range.step}`);
  }
  if (entry.format) bits.push(`颜色格式：${entry.format}`);
  return bits.join("｜");
}

export interface ThemeKeysText {
  text: string;
  count: number;
  sectionCount: number;
}

/**
 * 生成整段可复制的文本：前半段是给 AI 的指令（输出格式 + 约束），
 * 后半段是当前主题真实存在的 key 清单。
 */
export function buildThemeKeysText(
  sections: readonly StyleSection[],
  values: SettingValues,
): ThemeKeysText {
  const entries = collectThemeKeys(sections, values);
  const bySection = new Map<string, { name: string; entries: ThemeKeyEntry[] }>();
  for (const entry of entries) {
    const group = bySection.get(entry.sectionId);
    if (group) group.entries.push(entry);
    else bySection.set(entry.sectionId, { name: entry.sectionName, entries: [entry] });
  }

  const intro = [
    "我在用 Obsidian 的 Style Settings 主题。请帮我生成一套「整体配色方案」，直接给出可用的 JSON。",
    "",
    "## 输出格式",
    '{"name":"方案名","values":{"分类ID@@设置ID": 值}}',
    "",
    "## 规则",
    "1. key 只能来自下面清单，不要编造；清单里没有的 key 一律不要出现在 values 里（不同主题版本 key 不同，旧 key 不会生效）。",
    "2. 标 `[class-select]` / `[variable-select]` 的项，值只能取该行「可选」里列出的 value（`value=显示名` 取等号前的部分）。",
    "3. 颜色写 `#rrggbb`（需要透明度用 8 位 hex 或 `rgb(...)`）；开关写 `true` / `false`；数字不要超出「范围」。",
    "4. 只输出 JSON 本身，不要解释、不要 Markdown 代码块。",
    "5. 可以只放你真正要改的项；但一套完整外观通常需要同时给出背景、文字、强调色、边框、代码块等相关项。",
    "6. 标「（整体配色下拉）」的那一项是主题自带的整套外观开关，除非你明确要换掉它，否则不要动。",
    "",
    `## 可配置项（共 ${entries.length} 个键，${bySection.size} 个分类）`,
  ];

  const body: string[] = [];
  for (const [sectionId, group] of bySection) {
    body.push("", `### ${group.name}（${sectionId}）`);
    for (const entry of group.entries) body.push(lineOf(entry));
  }

  const tail = [
    "",
    "## 备注",
    "- 清单来自我当前加载的主题版本；如果你写过某个 key 却不在清单里，说明它在这个版本已失效。",
    "- 只改外观，不要输出清单以外的键名。",
  ];

  return {
    text: [...intro, ...body, ...tail].join("\n"),
    count: entries.length,
    sectionCount: bySection.size,
  };
}
