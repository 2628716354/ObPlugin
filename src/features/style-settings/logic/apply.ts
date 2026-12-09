/**
 * 把「配置 + 用户值」转成可直接落到页面上的 CSS 变量 / body class。
 *
 * 纯函数：不读 document、不写 DOM，方便单测；DOM 相关操作在 controller 里。
 * 颜色转换基于公开的 chroma-js（MIT），自行实现 8 种输出格式，不依赖原插件代码。
 */
import chroma from "chroma-js";
import type {
  ColorFormat,
  ParsedStyleSettings,
  StyleApplyPlan,
  StyleSettingDef,
  StyleSettingValues,
} from "./types";
import { valueFor, type ThemeVariant } from "./values";

const COLOR_FORMATS: ColorFormat[] = [
  "hex",
  "rgb",
  "rgb-values",
  "rgb-split",
  "hsl",
  "hsl-values",
  "hsl-split",
  "hsl-split-decimal",
];

function asColor(input: unknown): chroma.Color | null {
  try {
    return chroma(String(input));
  } catch {
    return null;
  }
}

function round(value: number, digits = 0): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 生成某个颜色变量的一条或多条声明。
 * 例如 rgb-split 会拆成 `--accent-r/g/b`，alt-format 由调用方另行合并。
 */
export function formatColor(
  name: string,
  input: unknown,
  format: ColorFormat,
  opacity: boolean,
): Record<string, string> {
  const color = asColor(input);
  if (!color) return { [name]: String(input ?? "") };
  const [r, g, b] = color.rgb();
  const [h, s, l] = color.hsl();
  const alpha = round(color.alpha(), 3);
  const solid = color.alpha(1);

  switch (format) {
    case "hex":
      return { [name]: opacity ? color.hex() : solid.hex() };
    case "rgb":
      return { [name]: opacity ? color.css() : solid.css() };
    case "rgb-values":
      return { [name]: opacity ? `${r}, ${g}, ${b}, ${alpha}` : `${r}, ${g}, ${b}` };
    case "rgb-split": {
      const result: Record<string, string> = {
        [`${name}-r`]: String(round(r)),
        [`${name}-g`]: String(round(g)),
        [`${name}-b`]: String(round(b)),
      };
      if (opacity) result[`${name}-a`] = String(alpha);
      return result;
    }
    case "hsl": {
      const target = opacity ? color : solid;
      return { [name]: target.css("hsl") };
    }
    case "hsl-values": {
      const text = `${round(h)}, ${round(s)}%, ${round(l)}%`;
      return { [name]: opacity ? `${text}, ${alpha}` : text };
    }
    case "hsl-split": {
      const result: Record<string, string> = {
        [`${name}-h`]: String(round(h)),
        [`${name}-s`]: String(round(s)),
        [`${name}-l`]: String(round(l)),
      };
      if (opacity) result[`${name}-a`] = String(alpha);
      return result;
    }
    case "hsl-split-decimal": {
      const result: Record<string, string> = {
        [`${name}-h`]: String(round(h)),
        [`${name}-s`]: String(round(s / 100, 3)),
        [`${name}-l`]: String(round(l / 100, 3)),
      };
      if (opacity) result[`${name}-a`] = String(alpha);
      return result;
    }
  }
}

function clamp(value: number, min: number, max: number, step: number): number {
  const bounded = Math.min(max, Math.max(min, value));
  if (!Number.isFinite(step) || step <= 0) return bounded;
  return min + Math.round((bounded - min) / step) * step;
}

/** 构建应用计划：普通变量 + 双主题变量 + 需要加到 body 的 class */
export function buildStyleApplyPlan(
  configs: ParsedStyleSettings[],
  values: StyleSettingValues,
): StyleApplyPlan {
  const variables: Record<string, string> = {};
  const themed: StyleApplyPlan["themed"] = { light: {}, dark: {} };
  const classes: string[] = [];
  /** 渐变要从「同配置内其它颜色控件的当前值」取色，这里按配置存原始颜色 */
  const rawColors = new Map<string, Record<string, string>>();

  for (const config of configs) {
    const colors: Record<string, string> = {};
    rawColors.set(config.id, colors);

    for (const def of config.settings) {
      const value = valueFor(values, def, config.id);
      switch (def.type) {
        case "heading":
        case "info-text":
        case "color-gradient":
          break;

        case "class-toggle":
          if (value === true) classes.push(def.id);
          break;

        case "class-select": {
          const className = typeof value === "string" ? value.trim() : "";
          if (className && className.toLowerCase() !== "none") classes.push(className);
          break;
        }

        case "variable-text": {
          const text = String(value);
          variables[def.id] = def.quotes ? `'${text.replace(/'/g, "\\'")}'` : text;
          break;
        }

        case "variable-number":
          variables[def.id] = `${value}${def.format}`;
          break;

        case "variable-number-slider": {
          const numeric = typeof value === "number" ? value : Number(value);
          const safe = Number.isFinite(numeric)
            ? clamp(numeric, def.min, def.max, def.step)
            : def.min;
          variables[def.id] = `${safe}${def.format}`;
          break;
        }

        case "variable-select":
          variables[def.id] = String(value);
          break;

        case "variable-color": {
          colors[def.id] = String(value);
          const format = COLOR_FORMATS.includes(def.format as ColorFormat)
            ? (def.format as ColorFormat)
            : "hex";
          Object.assign(variables, formatColor(def.id, value, format, def.opacity));
          for (const alt of def.altFormats) {
            Object.assign(variables, formatColor(alt.id, value, alt.format, def.opacity));
          }
          break;
        }

        case "variable-themed-color": {
          // 渐变引用只写基础 id，默认取亮色值
          colors[def.id] = String(valueFor(values, def, config.id, "light"));
          for (const theme of ["light", "dark"] as ThemeVariant[]) {
            const color = valueFor(values, def, config.id, theme);
            colors[`${def.id}/${theme}`] = String(color);
            const format = COLOR_FORMATS.includes(def.format as ColorFormat)
              ? (def.format as ColorFormat)
              : "hex";
            Object.assign(
              themed[theme],
              formatColor(def.id, color, format, def.opacity),
            );
            for (const alt of def.altFormats) {
              Object.assign(
                themed[theme],
                formatColor(alt.id, color, alt.format, def.opacity),
              );
            }
          }
          break;
        }
      }
    }

    // 渐变依赖其它颜色控件的当前值，必须等本配置的普通控件都处理完再算
    for (const def of config.settings) {
      if (def.type !== "color-gradient") continue;
      const from = colors[def.from];
      const to = colors[def.to];
      if (from === undefined || to === undefined) continue;
      const start = asColor(from);
      const end = asColor(to);
      if (!start || !end) continue;
      const mode = (["hsl", "rgb", "hex"].includes(def.format) ? def.format : "rgb") as
        | "hsl"
        | "rgb";
      const step = def.gradientStep > 0 ? def.gradientStep : 10;
      const scale = chroma.scale([start, end]).mode(mode === "hsl" ? "hsl" : "rgb");
      const format: ColorFormat = def.format === "hsl" ? "hsl" : def.format === "hex" ? "hex" : "rgb";
      for (let index = 0; index <= 100; index += step) {
        const suffix = def.pad > 0 ? String(index).padStart(def.pad, "0") : String(index);
        Object.assign(
          variables,
          formatColor(`${def.id}-${suffix}`, scale(index / 100), format, false),
        );
      }
    }
  }

  return { variables, themed, classes: [...new Set(classes)] };
}
