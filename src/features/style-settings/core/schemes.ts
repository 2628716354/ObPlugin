/**
 * 用户自定义的「整体配色方案」。
 *
 * 主题提供的整体配色下拉（Blue Topaz 的 `color-scheme-options` 之类）只有主题作者
 * 内置的几套；用户自己调出来的整套外观（文件夹颜色、图标开关、body class 等）没有
 * 地方保存复用。这里把当前全部设置值存成快照，并把方案作为额外选项注入那个下拉。
 */
import { SettingType } from "./types";
import type { SettingValue, SettingValues, StyleSetting } from "./types";

export interface StyleScheme {
  id: string;
  name: string;
  /** 保存时的完整设置快照：`sectionId@@settingId` → 值 */
  values: SettingValues;
  /** 毫秒时间戳，用于列表排序与展示 */
  createdAt: number;
}

/** 下拉里方案选项的 value 前缀；主题选项都是 body class 名，不会撞 */
const OPTION_PREFIX = "__obplugin_scheme__:";

export function schemeOptionValue(id: string): string {
  return `${OPTION_PREFIX}${id}`;
}

export function isSchemeOptionValue(value: string): boolean {
  return value.startsWith(OPTION_PREFIX);
}

export function schemeIdFromOption(value: string): string | null {
  return value.startsWith(OPTION_PREFIX) ? value.slice(OPTION_PREFIX.length) : null;
}

/**
 * 判断一个下拉是不是「整体配色」。
 *
 * 只认 class-select / variable-select：两类的效果都是切 body class 或变量。
 * 先看 id（`color-scheme-options`、`xxx-palette`），再退回本地化标题
 * （`整体配色选择`、`Color palette`）。
 *
 * ⚠️ Blue Topaz 还有「彩色文件夹 → Folder Color Palette」，id / 标题同样带
 * palette / color palette，但它是文件夹配色小工具，不是整体外观。必须显式排除，
 * 否则「主题配色」tab 会多出 Style 1~6、Custom 等主题下拉里根本没有的项。
 */
export function isSchemeSelector(setting: StyleSetting): boolean {
  if (
    setting.type !== SettingType.CLASS_SELECT &&
    setting.type !== SettingType.VARIABLE_SELECT
  ) {
    return false;
  }

  const id = setting.id.toLowerCase();
  const titles = [
    setting.title,
    setting["title.zh"],
    setting["title.en"],
  ]
    .filter((text): text is string => Boolean(text))
    .join(" ")
    .toLowerCase();
  const signature = `${id} ${titles}`;
  if (/folder|colorful|文件夹|彩色文件夹/.test(signature)) return false;
  if (/(^|[-_.])scheme([-_.]|$)|(^|[-_.])palette([-_.]|$)/.test(id)) return true;
  return /整体配色|配色选择|color scheme|color palette/.test(titles);
}

/** 两份设置值是否完全一致（键集合与每个值都要相等） */
export function sameValues(a: SettingValues, b: SettingValues): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/** 当前值是否正好等于某个方案 —— 用来在下拉里回显方案名 */
export function findSchemeForValues(
  values: SettingValues,
  schemes: readonly StyleScheme[],
): StyleScheme | null {
  for (const scheme of schemes) {
    if (sameValues(values, scheme.values)) return scheme;
  }
  return null;
}

/**
 * 解析「编辑方案」弹窗里的 JSON 文本。
 *
 * 编辑方案本质就是改 JSON：非对象、缺键、非标量都在这里挡掉，不能让一份坏快照
 * 覆盖磁盘上原本能用的配色文件。
 */
export function parseSchemeValues(raw: string): SettingValues {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("JSON 格式不正确，请检查括号与逗号");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON 顶层必须是一个对象");
  }
  const values = sanitizeSettingValues(parsed);
  if (!Object.keys(values).length) {
    throw new Error('至少要有一个形如 "分类@@设置名" 的标量键值');
  }
  return values;
}

/** 生成一个不会与已有方案冲突的 id */
export function createSchemeId(existing: readonly StyleScheme[]): string {
  const base = `scheme-${Date.now().toString(36)}`;
  const taken = new Set(existing.map((scheme) => scheme.id));
  let id = base;
  let index = 2;
  while (taken.has(id)) {
    id = `${base}-${index}`;
    index += 1;
  }
  return id;
}

/** 只保留标量、且键是 `section@@setting` 形式的项；与 data.json 的存储格式一致 */
export function sanitizeSettingValues(raw: unknown): SettingValues {
  const values: SettingValues = {};
  if (!raw || typeof raw !== "object") return values;
  for (const [key, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!key.trim() || !key.includes("@@")) continue;
    const valid =
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item));
    if (valid) values[key] = item as SettingValue;
  }
  return values;
}

function sanitizeSchemeId(raw: string): string {
  return raw.trim().replace(/[^\w-]/g, "").slice(0, 64);
}

/** 读 data.json 时规整方案列表：丢掉坏条目与重复 id，值统一走标量过滤 */
export function normalizeSchemes(raw: unknown): StyleScheme[] {
  if (!Array.isArray(raw)) return [];
  const schemes: StyleScheme[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? sanitizeSchemeId(record.id) : "";
    const name = typeof record.name === "string" ? record.name.trim().slice(0, 60) : "";
    if (!id || !name || seen.has(id)) continue;
    const values = sanitizeSettingValues(record.values);
    if (!Object.keys(values).length) continue;
    seen.add(id);
    schemes.push({
      id,
      name,
      values,
      createdAt:
        typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
          ? record.createdAt
          : 0,
    });
  }
  return schemes;
}
