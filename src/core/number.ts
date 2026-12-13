/**
 * 数值归一化：全项目唯一的「校验 + 夹紧」实现。
 *
 * 设置面板里 token 数、温度、延时、阈值这类字段都要「非数字回落默认值，再夹到区间」。
 * 原 config.ts 与 hover-editor/core.ts 各写一份，行为只在「是否接受数字字符串」
 * 与「是否取整」上不同，这里用选项表达。
 */
export interface ClampNumberOptions {
  /** 无法解析时使用的默认值 */
  fallback: number;
  min: number;
  max: number;
  /** 四舍五入成整数（token 数、延时、条数这类字段） */
  round?: boolean;
  /** 允许把数字字符串解析成数字（用户手填的输入框用） */
  coerceString?: boolean;
}

export function clampNumber(value: unknown, options: ClampNumberOptions): number {
  const { fallback, min, max, round = false, coerceString = false } = options;

  let parsed: number;
  if (typeof value === "number") {
    parsed = value;
  } else if (coerceString) {
    if (value === null || value === undefined || value === "") return fallback;
    parsed = Number(value);
  } else {
    return fallback;
  }

  if (!Number.isFinite(parsed)) return fallback;
  const normalized = round ? Math.round(parsed) : parsed;
  return Math.min(max, Math.max(min, normalized));
}
