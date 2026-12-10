/**
 * 颜色变量生成：把用户选中的颜色按主题作者声明的 format 展开成一个或多个 CSS 变量。
 * 纯函数，不碰 DOM，便于测试；颜色解析/转换走自研 core/color.ts。
 */
import { CssColor, mixColors, parseColor } from "./color";
import type { AltColorFormat, ColorFormat } from "./types";

export interface VariableKV {
  key: string;
  value: string;
}

export function safeRound(value: number): number {
  return Number.isNaN(value) ? 0 : Math.round(value);
}

export function safeNum(value: number): number {
  return Number.isNaN(value) ? 0 : value;
}

export function isValidColor(value: unknown): value is string {
  return typeof value === "string" && /^(#|rgb|hsl)/i.test(value);
}

/** 已保存的颜色要比默认值更严：坏取色器可能写出 "NaN" 字符串。 */
export function isValidSavedColor(value: unknown): value is string {
  return isValidColor(value) && !/NaN/i.test(value);
}

type Color = CssColor;

function hexVars(key: string, colorText: string): VariableKV[] {
  // hex 格式保留作者/用户写的原串（大小写、简写都尊重），只做有效性校验
  return [{ key, value: colorText }];
}

function hslVars(key: string, color: Color, opacity: boolean | undefined): VariableKV[] {
  return [{ key, value: color.css("hsl") }];
}

function hslValueVars(key: string, color: Color, opacity: boolean | undefined): VariableKV[] {
  const [h, s, l] = color.hsl();
  const alpha = opacity ? `,${safeNum(color.alpha())}` : "";
  return [
    {
      key,
      value: `${safeNum(h)},${safeNum(s) * 100}%,${safeNum(l) * 100}%${alpha}`,
    },
  ];
}

function hslSplitVars(
  key: string,
  color: Color,
  opacity: boolean | undefined,
  decimal: boolean,
): VariableKV[] {
  const [h, s, l] = color.hsl();
  const out: VariableKV[] = [
    { key: `${key}-h`, value: safeNum(h).toString() },
    {
      key: `${key}-s`,
      value: `${decimal ? safeNum(s) : safeNum(s) * 100}${decimal ? "" : "%"}`,
    },
    {
      key: `${key}-l`,
      value: `${decimal ? safeNum(l) : safeNum(l) * 100}${decimal ? "" : "%"}`,
    },
  ];
  if (opacity) out.push({ key: `${key}-a`, value: safeNum(color.alpha()).toString() });
  return out;
}

function rgbVars(key: string, color: Color): VariableKV[] {
  return [{ key, value: color.css() }];
}

function rgbValueVars(key: string, color: Color, opacity: boolean | undefined): VariableKV[] {
  const [r, g, b] = color.rgb();
  const alpha = opacity ? `, ${safeNum(color.alpha())}` : "";
  return [
    { key, value: `${safeRound(r)}, ${safeRound(g)}, ${safeRound(b)}${alpha}` },
  ];
}

function rgbSplitVars(key: string, color: Color, opacity: boolean | undefined): VariableKV[] {
  const [r, g, b] = color.rgb();
  const out: VariableKV[] = [
    { key: `${key}-r`, value: safeRound(r).toString() },
    { key: `${key}-g`, value: safeRound(g).toString() },
    { key: `${key}-b`, value: safeRound(b).toString() },
  ];
  if (opacity) out.push({ key: `${key}-a`, value: safeNum(color.alpha()).toString() });
  return out;
}

/**
 * 生成某个变量的全部 CSS 声明（包含 alt-format 派生变量）。
 * 颜色无法解析时返回空数组，不让坏值污染样式表。
 */
export function generateColorVariables(
  key: string,
  format: ColorFormat,
  colorText: string,
  opacity: boolean | undefined = false,
  alternateFormats: AltColorFormat[] = [],
): VariableKV[] {
  const color = parseColor(colorText);
  if (!color) return [];

  const alts = alternateFormats.flatMap((alt) =>
    generateColorVariables(alt.id, alt.format, colorText, opacity),
  );
  const primary = (() => {
    switch (format) {
      case "hex":
        return hexVars(key, colorText);
      case "hsl":
        return hslVars(key, color, opacity);
      case "hsl-values":
        return hslValueVars(key, color, opacity);
      case "hsl-split":
        return hslSplitVars(key, color, opacity, false);
      case "hsl-split-decimal":
        return hslSplitVars(key, color, opacity, true);
      case "rgb":
        return rgbVars(key, color);
      case "rgb-values":
        return rgbValueVars(key, color, opacity);
      case "rgb-split":
        return rgbSplitVars(key, color, opacity);
    }
  })();
  return [...primary, ...alts];
}

/** 从 from 到 to 按 step 取色，生成 -00/-10/… 系列变量。 */
export function generateGradientVariables(
  key: string,
  from: string,
  to: string,
  format: "hsl" | "rgb" | "hex",
  step: number,
  pad = 0,
): VariableKV[] {
  const fromColor = parseColor(from.trim());
  const toColor = parseColor(to.trim());
  if (!fromColor || !toColor) return [];
  const out: VariableKV[] = [];
  for (let i = 0; i <= 100; i += 1) {
    if (i % step !== 0) continue;
    const color = mixColors(fromColor, toColor, i / 100);
    out.push(
      ...generateColorVariables(
        `${key}-${i.toString().padStart(pad, "0")}`,
        format,
        color.css(),
        color.alpha() !== 1,
      ),
    );
  }
  return out;
}

export { parseColor } from "./color";

/** 兼容旧命名的别名 */
export const isValidDefaultColor = isValidColor;
