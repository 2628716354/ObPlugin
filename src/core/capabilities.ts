/**
 * 功能注册的 Obsidian 能力（命令 / 功能区图标）的显示偏好：纯逻辑，不依赖 obsidian / DOM。
 *
 * 每个功能在 `register()` 里通过 FeatureHost 注册命令与功能区图标；main 侧的
 * `CapabilityRegistry` 会把每次注册登记下来，再按这里的偏好决定「挂不挂、叫什么、用哪个图标」。
 * 设置面板里每张功能卡片标题旁的齿轮就是这套偏好的入口。
 */

/**
 * 能力种类：命令面板里的命令 / 左侧功能区图标 / 右键菜单项。
 * 右键菜单项也算注册点：同样会出现在卡片标题旁齿轮的能力清单里，可隐藏、改名、换图标。
 */
export type CapabilityKind = "command" | "ribbon" | "menu";

/** 单条能力的覆盖项；字段为空表示沿用功能注册时的默认值 */
export interface CapabilityPref {
  /** true = 不挂载（命令面板 / 功能区都不再出现） */
  hidden?: boolean;
  /** 自定义显示名；命令名会出现在命令面板，图标名会出现在悬浮提示 */
  label?: string;
  /** 功能区图标的自定义图标名（Obsidian / lucide 图标 id） */
  icon?: string;
}

/** featureId → 能力 key → 覆盖项；只存用户改过的条目 */
export type CapabilityPrefs = Record<string, Record<string, CapabilityPref>>;

const MAX_LABEL = 80;
const MAX_ICON = 60;

/** 能力的稳定 key：命令用命令 id，功能区图标用默认标题，改名不会丢偏好 */
export function capabilityKey(kind: CapabilityKind, id: string): string {
  return `${kind}:${id.trim()}`;
}

/** 注册表内部键：同一功能的同一能力只占一行，重名图标由调用方加序号 */
export function capabilityEntryId(featureId: string, key: string): string {
  return `${featureId}::${key}`;
}

/** 单条覆盖项规整：只保留有意义的值，空串当作「没设」，全空返回 {} */
export function normalizeCapabilityPref(value: unknown): CapabilityPref {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const data = value as Record<string, unknown>;
  const pref: CapabilityPref = {};
  if (data.hidden === true) pref.hidden = true;
  const label = typeof data.label === "string" ? data.label.trim().slice(0, MAX_LABEL) : "";
  if (label) pref.label = label;
  const icon = typeof data.icon === "string" ? data.icon.trim().slice(0, MAX_ICON) : "";
  if (icon) pref.icon = icon;
  return pref;
}

/** data.json 里的能力偏好整体规整：丢掉坏数据与空条目 */
export function normalizeCapabilities(value: unknown): CapabilityPrefs {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: CapabilityPrefs = {};
  for (const [rawFeatureId, rawEntries] of Object.entries(value as Record<string, unknown>)) {
    const featureId = rawFeatureId.trim();
    if (!featureId) continue;
    if (!rawEntries || typeof rawEntries !== "object" || Array.isArray(rawEntries)) continue;

    const entries: Record<string, CapabilityPref> = {};
    for (const [rawKey, rawPref] of Object.entries(rawEntries as Record<string, unknown>)) {
      const key = rawKey.trim();
      if (!key) continue;
      const pref = normalizeCapabilityPref(rawPref);
      if (Object.keys(pref).length > 0) entries[key] = pref;
    }
    if (Object.keys(entries).length > 0) result[featureId] = entries;
  }
  return result;
}

/** 实际显示名：用户改过就用用户的，没改（或清空）用功能注册时的默认名 */
export function resolveCapabilityLabel(pref: CapabilityPref | undefined, fallback: string): string {
  const label = pref?.label?.trim();
  return label || fallback;
}

/** 实际图标名：同上，清空即回到默认图标 */
export function resolveCapabilityIcon(pref: CapabilityPref | undefined, fallback: string): string {
  const icon = pref?.icon?.trim();
  return icon || fallback;
}

export function isCapabilityHidden(pref: CapabilityPref | undefined): boolean {
  return pref?.hidden === true;
}

/**
 * 卡片齿轮按钮的悬浮提示：让人一眼看出「有几条、隐藏了几条」。
 * 没有任何可管理能力时返回空串（调用方据此不渲染齿轮）。
 */
export function capabilitySummary(views: { kind: CapabilityKind; hidden: boolean }[]): string {
  const commands = views.filter((view) => view.kind === "command");
  const ribbons = views.filter((view) => view.kind === "ribbon");
  const menus = views.filter((view) => view.kind === "menu");
  const parts: string[] = [];
  if (commands.length > 0) parts.push(`命令 ${commands.length}`);
  if (ribbons.length > 0) parts.push(`图标 ${ribbons.length}`);
  if (menus.length > 0) parts.push(`菜单 ${menus.length}`);
  if (parts.length === 0) return "";
  const hidden = views.filter((view) => view.hidden).length;
  return hidden > 0 ? `${parts.join(" · ")}（隐藏 ${hidden}）` : parts.join(" · ");
}
