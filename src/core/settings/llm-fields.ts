/** LLM 数值设置的夹紧规则，主设置面板与高级弹窗共用 */
export interface LlmNumericTarget {
  temperature: number;
  maxTokens: number;
  contextTokenBudget: number;
}

export interface LlmNumericInput {
  temperature: unknown;
  maxTokens: unknown;
  contextTokenBudget: unknown;
}

/** 空输入框不算 0：用户清空时保持原设置，避免被夹紧成最小值 */
function parsed(value: unknown): number | null {
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** 把面板输入（字符串或数字）夹紧到合法范围；空串与非有限值保持原设置不变 */
export function clampLlmNumbers(target: LlmNumericTarget, raw: LlmNumericInput): void {
  const temperature = parsed(raw.temperature);
  if (temperature !== null) target.temperature = Math.min(2, Math.max(0, temperature));
  const maxTokens = parsed(raw.maxTokens);
  if (maxTokens !== null) target.maxTokens = Math.min(131072, Math.max(1, Math.round(maxTokens)));
  const budget = parsed(raw.contextTokenBudget);
  if (budget !== null) target.contextTokenBudget = Math.min(1000000, Math.max(1000, Math.round(budget)));
}
