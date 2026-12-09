/** 数值输入解析：非法值返回 null，避免 NaN / Infinity 流进 CSS 变量。 */
export function parseNumericInput(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = trimmed.includes(".") ? Number.parseFloat(trimmed) : Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : null;
}
