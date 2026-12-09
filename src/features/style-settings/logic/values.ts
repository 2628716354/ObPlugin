/**
 * 用户值的持久化与类型规整（纯函数）。
 *
 * 键形如 `配置id/控件id`，双主题颜色再多一级 `/light`、`/dark`。
 * 只保留当前 CSS 里仍然存在的控件，避免片段被删后 data.json 无限膨胀。
 */
import type {
  ParsedStyleSettings,
  StyleSettingDef,
  StyleSettingValues,
} from "./types";

export type ThemeVariant = "light" | "dark";

export function settingKey(configId: string, settingId: string, theme?: ThemeVariant): string {
  return theme ? `${configId}/${settingId}/${theme}` : `${configId}/${settingId}`;
}

/** 控件默认值（双主题颜色按 light / dark 分开） */
export function defaultValueFor(def: StyleSettingDef, theme?: ThemeVariant): string | number | boolean {
  if (def.type === "variable-themed-color") {
    return theme === "dark" ? def.defaultDark : def.defaultLight;
  }
  return def.defaultValue;
}

export function valueFor(
  values: StyleSettingValues,
  def: StyleSettingDef,
  configId: string,
  theme?: ThemeVariant,
): string | number | boolean {
  const key = settingKey(configId, def.id, theme);
  return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : defaultValueFor(def, theme);
}

/** 把某个控件的值转成合法类型，防止手改 data.json 后界面崩掉 */
function coerce(value: unknown, def: StyleSettingDef): string | number | boolean | null {
  if (def.type === "class-toggle") {
    return typeof value === "boolean" ? value : null;
  }
  if (def.type === "variable-number" || def.type === "variable-number-slider") {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
      return Number(value);
    }
    return null;
  }
  return typeof value === "string" ? value : null;
}

/**
 * 规整落盘值：只保留仍存在的控件，且类型合法。
 * 与默认值相同的值也保留——用户可能只是显式确认了默认值，删掉没有收益。
 */
export function normalizeStyleSettingValues(
  raw: unknown,
  configs: ParsedStyleSettings[],
): StyleSettingValues {
  const source = raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const result: StyleSettingValues = {};

  for (const config of configs) {
    for (const def of config.settings) {
      const themes: (ThemeVariant | undefined)[] =
        def.type === "variable-themed-color" ? ["light", "dark"] : [undefined];
      for (const theme of themes) {
        const key = settingKey(config.id, def.id, theme);
        if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
        const value = coerce(source[key], def);
        if (value !== null) result[key] = value;
      }
    }
  }
  return result;
}

/** 删除某个配置下的所有用户值（重置按钮用） */
export function dropConfigValues(values: StyleSettingValues, configId: string): StyleSettingValues {
  const prefix = `${configId}/`;
  const result: StyleSettingValues = {};
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith(prefix)) result[key] = value;
  }
  return result;
}

/** 合并导入的值：只接受当前配置里存在的键，未知键静默忽略 */
export function mergeImportedValues(
  current: StyleSettingValues,
  imported: unknown,
  configs: ParsedStyleSettings[],
): StyleSettingValues {
  return { ...current, ...normalizeStyleSettingValues(imported, configs) };
}
