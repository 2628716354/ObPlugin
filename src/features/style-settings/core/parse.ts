/**
 * 从 CSS 文本里提取 @settings 注释块并解析成结构化配置。
 *
 * YAML 解析交给 Obsidian 自带的 `parseYaml`（宿主已内置，不额外打包 js-yaml，省 40 KB+）；
 * CSS 扫描与结构校验仍是纯函数，测试里由 mock 提供 parseYaml。
 */
import { parseYaml } from "obsidian";
import { detectIndent } from "./indent";
import { validateSetting } from "./validate";
import type { StyleSection, StyleSetting, ValidationWarning } from "./types";
import { errorMessage } from "../../../core/errors";

/** 供测试/外部一次性匹配使用；内部扫描一律新建正则，避免共享 lastIndex */
export const settingRegExp = /\/\*!?\s*@settings[\r\n]+?([\s\S]+?)\*\//g;

/** 每次调用都新建正则，避免共享 lastIndex 导致上一张样式表出错后漏解析后面的块 */
export function extractSettingBlocks(cssText: string): string[] {
  const pattern = /\/\*!?\s*@settings[\r\n]+?([\s\S]+?)\*\//g;
  const blocks: string[] = [];
  for (const match of cssText.matchAll(pattern)) {
    if (match[1]) blocks.push(match[1]);
  }
  return blocks;
}

export function extractSectionName(block: string, cssText: string): string | null {
  const name = /^name:\s*(.+)$/m.exec(block) ?? /^name:\s*(.+)$/m.exec(cssText);
  return name?.[1]?.trim() ?? null;
}

export interface ParsedBlock {
  section: StyleSection;
  warnings: ValidationWarning[];
}

/** 解析单块 YAML；语法错误以 thrown Error 交给调用方记成 error。 */
export function parseSettingBlock(raw: string): ParsedBlock | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const indent = detectIndent(text);
  const loaded = parseYaml(text.replace(/\t/g, indent.type === "space" ? indent.indent : "    ")) as
    | Partial<StyleSection>
    | undefined;
  if (!loaded || !Array.isArray(loaded.settings)) return undefined;

  const warnings: ValidationWarning[] = [];
  const settings: StyleSetting[] = [];
  for (const item of loaded.settings) {
    if (!item || typeof item !== "object") continue;
    const result = validateSetting(item as StyleSetting);
    settings.push(result.setting);
    warnings.push(...result.warnings);
  }
  if (!settings.length || !loaded.id || !loaded.name) return undefined;

  return {
    section: {
      name: String(loaded.name),
      id: String(loaded.id),
      collapsed: loaded.collapsed ?? true,
      settings,
    },
    warnings,
  };
}

/** 扫描一张样式表：返回该表里的全部块与错误清单。 */
export function parseStyleSheet(
  cssText: string,
): { sections: StyleSection[]; warnings: Array<{ name: string; warning: ValidationWarning }>; errors: Array<{ name: string; error: string }> } {
  const sections: StyleSection[] = [];
  const warnings: Array<{ name: string; warning: ValidationWarning }> = [];
  const errors: Array<{ name: string; error: string }> = [];

  for (const block of extractSettingBlocks(cssText)) {
    const name = extractSectionName(block, cssText) ?? "unknown";
    try {
      const parsed = parseSettingBlock(block);
      if (!parsed) continue;
      sections.push(parsed.section);
      for (const warning of parsed.warnings) warnings.push({ name, warning });
    } catch (error) {
      errors.push({ name, error: errorMessage(error) });
    }
  }
  return { sections, warnings, errors };
}
