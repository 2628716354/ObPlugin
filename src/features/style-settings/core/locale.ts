/** 界面文案与 @settings 里的多语言标题/描述解析（自研实现，不依赖上游语言包）。 */
import type { SettingMeta } from "./types";

type Lang = string | null;

/** 渲染一次面板要取上千次标题，localStorage 读一次就够（换语言由 Obsidian 重载界面） */
let cachedLang: Lang | undefined;

function currentLang(): Lang {
  if (typeof window === "undefined") return null;
  if (cachedLang !== undefined) return cachedLang;
  try {
    cachedLang = window.localStorage.getItem("language");
  } catch {
    cachedLang = null;
  }
  return cachedLang;
}

/** 语言切换后调用，丢弃缓存的界面语言 */
export function resetLocaleCache(): void {
  cachedLang = undefined;
}

export function localizedTitle(setting: SettingMeta): string {
  const lang = currentLang();
  const value = lang ? (setting[`title.${lang}`] as string | undefined) : undefined;
  return value || setting.title || "";
}

export function localizedDescription(setting: SettingMeta): string | undefined {
  const lang = currentLang();
  const value = lang ? (setting[`description.${lang}`] as string | undefined) : undefined;
  return value || setting.description || undefined;
}

/** 面板文案按 Obsidian 当前语言给中英两版，未覆盖的语言回退英文。 */
const LABELS: Record<string, Record<string, string>> = {
  zh: {
    "Search settings": "搜索样式设置…",
    Import: "导入",
    Export: "导出",
    Reset: "恢复默认",
    "Restore default": "恢复默认",
    "No style settings found": "没有找到样式设置",
    "Import style setting": "导入样式设置",
    "Paste config here": "在此粘贴配置 JSON",
    "Save": "保存",
    "Copy to clipboard": "复制到剪贴板",
    "Download": "下载",
    "Results": "条结果",
    "Default:": "默认值：",
    "Pick color": "点击取色",
    Cancel: "取消",
    Confirm: "确定",
    Light: "浅色",
    Dark: "深色",
    "Error:": "错误：",
  },
};

export function label(text: string): string {
  const lang = currentLang();
  if (!lang) return text;
  const base = lang.split("-")[0];
  return LABELS[lang]?.[text] ?? LABELS[base]?.[text] ?? text;
}

/** 文本变量写进 CSS 前去掉会破坏声明的字符；空串保留为 `""` 供变量层识别。 */
export function sanitizeText(value: string): string {
  return value === "" ? '""' : value.replace(/[;<>]/g, "");
}
