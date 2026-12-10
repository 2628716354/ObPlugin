/**
 * 「整体配色」的统一模型：主题内置配色与用户方案放在同一层管理。
 *
 * 两类东西语义不同，但对用户来说是同一件事（挑一套整体外观）：
 * - **主题内置**：CSS 里 `class-select` / `variable-select` 的选项（Blue Topaz 的
 *   `color-scheme-options` 有十几项），本质上只是「写一个键」（body class 或变量值），
 *   不动其它设置。
 * - **我的方案**：一份完整设置快照，落成 `style-schemes/<id>.json`，整批覆盖。
 *
 * 所以主题项**不抄成 JSON 文件**：它是从当前样式表派生出来的，主题一升级就过期，
 * 抄下来只会变成一堆陈旧副本；想把它据为己有，用「存为我的」快照一份即可（那一步
 * 才真正写 JSON）。这里把它们归一成 `PaletteEntry`，UI 只管渲染同一份列表。
 */
import { SettingType } from "./types";
import type {
  ClassSelect,
  SelectOption,
  SettingValues,
  StyleSection,
  StyleSetting,
  VariableSelect,
} from "./types";
import { isSchemeSelector, type StyleScheme } from "./schemes";

/** 主题项写的是 body class 还是 CSS 变量，仅用于界面上的说明文字 */
export type PaletteKind = "class" | "variable";
export type PaletteSource = "theme" | "custom";

/** 主题内置的一条配色（一个下拉选项） */
export interface ThemePalette {
  id: string;
  name: string;
  /** 所属主题 / 片段 */
  from: string;
  sectionId: string;
  settingId: string;
  /** 那个下拉自己的标题，用来在 meta 里说明「这是哪个开关」 */
  settingTitle: string;
  kind: PaletteKind;
  /** 选中后要写入的值 */
  value: string;
}

/** 列表里的一行：主题项只带单个键，我的方案带整份快照 */
export interface PaletteEntry {
  id: string;
  name: string;
  source: PaletteSource;
  /** 主题项：来源 */
  from?: string;
  setting?: { sectionId: string; settingId: string; value: string; kind: PaletteKind };
  /** 我的方案：快照 */
  values?: SettingValues;
  createdAt?: number;
}

/**
 * 主题用「没有 value 的选项」当分组小标题（Blue Topaz 的
 * `=↓😺 Created by Topaz Community 🐵↓=` 就是写成 `value: null` 的）。
 * 这类选项只显示、不可选：选中的话会把字符串 "null" 当成 body class 写上。
 */
export function isDividerOption(option: string | SelectOption): boolean {
  return (
    typeof option !== "string" &&
    (option.value === null || option.value === undefined || option.value === "")
  );
}

/** 选项统一成 `{ label, value }`，丢掉分组标题 */
export function usableOptions(
  options: ReadonlyArray<string | SelectOption> | undefined,
): SelectOption[] {
  const result: SelectOption[] = [];
  for (const option of options ?? []) {
    if (typeof option === "string") {
      if (option) result.push({ label: option, value: option });
      continue;
    }
    if (!option || isDividerOption(option)) continue;
    result.push({ label: option.label || String(option.value), value: String(option.value) });
  }
  return result;
}

/** 从已解析的样式表里取出所有「整体配色」下拉的选项 */
export function collectThemePalettes(sections: StyleSection[]): ThemePalette[] {
  const palettes: ThemePalette[] = [];
  for (const section of sections) {
    for (const setting of section.settings) {
      if (!isSchemeSelector(setting)) continue;
      const kind: PaletteKind =
        setting.type === SettingType.VARIABLE_SELECT ? "variable" : "class";
      const options = usableOptions((setting as ClassSelect | VariableSelect).options);
      const empty = setting.type === SettingType.CLASS_SELECT && (setting as ClassSelect).allowEmpty;
      // 允许留空的下拉有「不套用」这一档；给它一个能看懂的名字
      if (empty) options.unshift({ label: "默认（不套用配色）", value: "none" });

      options.forEach((option, index) => {
        palettes.push({
          id: `theme::${section.id}@@${setting.id}::${index}`,
          name: option.label,
          from: section.name,
          sectionId: section.id,
          settingId: setting.id,
          settingTitle: setting.title,
          kind,
          value: option.value,
        });
      });
    }
  }
  return palettes;
}

/** 主题项 → 列表行 */
export function themeEntries(sections: StyleSection[]): PaletteEntry[] {
  return collectThemePalettes(sections).map((palette) => ({
    id: palette.id,
    name: palette.name,
    source: "theme",
    from: palette.from,
    setting: {
      sectionId: palette.sectionId,
      settingId: palette.settingId,
      value: palette.value,
      kind: palette.kind,
    },
  }));
}

/** 我的方案 → 列表行（新的在前） */
export function customEntries(schemes: readonly StyleScheme[]): PaletteEntry[] {
  return [...schemes]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((scheme) => ({
      id: scheme.id,
      name: scheme.name,
      source: "custom",
      values: scheme.values,
      createdAt: scheme.createdAt,
    }));
}

/**
 * 同一层的完整列表：我的方案在前（用户自己存的更常用），主题内置在后。
 * 两类不分组、不加标题，只靠行上的「主题 / 我的」标签区分。
 */
export function paletteEntries(
  sections: StyleSection[],
  schemes: readonly StyleScheme[],
): PaletteEntry[] {
  return [...customEntries(schemes), ...themeEntries(sections)];
}

/** 主题项是不是「当前正在用」：值相同且在用的不是某个我的方案 */
export function isThemePaletteActive(
  entry: PaletteEntry,
  current: SettingValues,
  activeCustomId: string | null,
): boolean {
  if (entry.source !== "theme" || !entry.setting) return false;
  if (activeCustomId) return false;
  return current[`${entry.setting.sectionId}@@${entry.setting.settingId}`] === entry.setting.value;
}
