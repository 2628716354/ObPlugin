/**
 * 样式设置的导入 / 导出（纯文本处理）。
 *
 * 导出两种格式：JSON（用户当前值，可再导入）与 CSS（把当前值固化成变量声明）。
 * CSS 导出只写实际生效的值，不重写片段里的 @settings 定义，避免破坏原片段。
 */
import { buildStyleApplyPlan } from "./apply";
import type { ParsedStyleSettings, StyleSettingValues } from "./types";

export interface StyleValuesFile {
  version: 1;
  values: StyleSettingValues;
}

export function exportValuesJson(values: StyleSettingValues): string {
  const payload: StyleValuesFile = { version: 1, values };
  return JSON.stringify(payload, null, 2);
}

/** 宽松解析 JSON：既接受 `{version, values}`，也接受直接的值表 */
export function parseValuesJson(text: string): StyleSettingValues | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const data = parsed as Record<string, unknown>;
  const raw = data.values !== undefined ? data.values : data;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const values: StyleSettingValues = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      values[key] = value;
    }
  }
  return values;
}

/** 把当前效果固化成一段可放进 CSS 片段的声明 */
export function exportStyleCss(
  configs: ParsedStyleSettings[],
  values: StyleSettingValues,
): string {
  const plan = buildStyleApplyPlan(configs, values);
  const lines = [
    "/* ObPlugin 样式设置导出：把下面的声明放到任意 CSS 片段里即可固化当前外观 */",
    "",
    "body {",
  ];
  for (const [name, value] of Object.entries(plan.variables)) {
    lines.push(`  --${name}: ${value};`);
  }
  for (const className of plan.classes) {
    lines.push(`  /* body class: ${className} */`);
  }
  lines.push("}");

  for (const theme of ["light", "dark"] as const) {
    const entries = Object.entries(plan.themed[theme]);
    if (entries.length === 0) continue;
    lines.push("", `body.theme-${theme}.css-settings-manager {`);
    for (const [name, value] of entries) lines.push(`  --${name}: ${value};`);
    lines.push("}");
  }
  return `${lines.join("\n")}\n`;
}
