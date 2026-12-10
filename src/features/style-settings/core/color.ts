/**
 * 轻量颜色解析与转换（替代 chroma-js）。
 *
 * 只覆盖 @settings 里实际会出现的输入：hex / rgb() / rgba() / hsl() / hsla() /
 * CSS 命名色 / transparent；输出格式与 chroma-js 3.x 对齐（含 css() 与 css("hsl")
 * 的舍入、alpha 写法，以及 scale 默认 rgb 空间的线性插值）。
 * 无法解析的颜色一律返回 null，调用方按「坏值不写样式表」处理。
 */

type RgbaTuple = [number, number, number, number];

/** chroma-js 的 w3cx11 命名色表，保留以兼容主题里写颜色名的情况。 */
const NAMED_COLORS: Record<string, string> = {
  aliceblue: "#f0f8ff", antiquewhite: "#faebd7", aqua: "#00ffff", aquamarine: "#7fffd4",
  azure: "#f0ffff", beige: "#f5f5dc", bisque: "#ffe4c4", black: "#000000",
  blanchedalmond: "#ffebcd", blue: "#0000ff", blueviolet: "#8a2be2", brown: "#a52a2a",
  burlywood: "#deb887", cadetblue: "#5f9ea0", chartreuse: "#7fff00", chocolate: "#d2691e",
  coral: "#ff7f50", cornflowerblue: "#6495ed", cornsilk: "#fff8dc", crimson: "#dc143c",
  cyan: "#00ffff", darkblue: "#00008b", darkcyan: "#008b8b", darkgoldenrod: "#b8860b",
  darkgray: "#a9a9a9", darkgreen: "#006400", darkgrey: "#a9a9a9", darkkhaki: "#bdb76b",
  darkmagenta: "#8b008b", darkolivegreen: "#556b2f", darkorange: "#ff8c00", darkorchid: "#9932cc",
  darkred: "#8b0000", darksalmon: "#e9967a", darkseagreen: "#8fbc8f", darkslateblue: "#483d8b",
  darkslategray: "#2f4f4f", darkslategrey: "#2f4f4f", darkturquoise: "#00ced1", darkviolet: "#9400d3",
  deeppink: "#ff1493", deepskyblue: "#00bfff", dimgray: "#696969", dimgrey: "#696969",
  dodgerblue: "#1e90ff", firebrick: "#b22222", floralwhite: "#fffaf0", forestgreen: "#228b22",
  fuchsia: "#ff00ff", gainsboro: "#dcdcdc", ghostwhite: "#f8f8ff", gold: "#ffd700",
  goldenrod: "#daa520", gray: "#808080", green: "#008000", greenyellow: "#adff2f",
  grey: "#808080", honeydew: "#f0fff0", hotpink: "#ff69b4", indianred: "#cd5c5c",
  indigo: "#4b0082", ivory: "#fffff0", khaki: "#f0e68c", laserlemon: "#ffff54",
  lavender: "#e6e6fa", lavenderblush: "#fff0f5", lawngreen: "#7cfc00", lemonchiffon: "#fffacd",
  lightblue: "#add8e6", lightcoral: "#f08080", lightcyan: "#e0ffff", lightgoldenrod: "#fafad2",
  lightgoldenrodyellow: "#fafad2", lightgray: "#d3d3d3", lightgreen: "#90ee90", lightgrey: "#d3d3d3",
  lightpink: "#ffb6c1", lightsalmon: "#ffa07a", lightseagreen: "#20b2aa", lightskyblue: "#87cefa",
  lightslategray: "#778899", lightslategrey: "#778899", lightsteelblue: "#b0c4de", lightyellow: "#ffffe0",
  lime: "#00ff00", limegreen: "#32cd32", linen: "#faf0e6", magenta: "#ff00ff",
  maroon: "#800000", maroon2: "#7f0000", maroon3: "#b03060", mediumaquamarine: "#66cdaa",
  mediumblue: "#0000cd", mediumorchid: "#ba55d3", mediumpurple: "#9370db", mediumseagreen: "#3cb371",
  mediumslateblue: "#7b68ee", mediumspringgreen: "#00fa9a", mediumturquoise: "#48d1cc",
  mediumvioletred: "#c71585", midnightblue: "#191970", mintcream: "#f5fffa", mistyrose: "#ffe4e1",
  moccasin: "#ffe4b5", navajowhite: "#ffdead", navy: "#000080", oldlace: "#fdf5e6",
  olive: "#808000", olivedrab: "#6b8e23", orange: "#ffa500", orangered: "#ff4500",
  orchid: "#da70d6", palegoldenrod: "#eee8aa", palegreen: "#98fb98", paleturquoise: "#afeeee",
  palevioletred: "#db7093", papayawhip: "#ffefd5", peachpuff: "#ffdab9", peru: "#cd853f",
  pink: "#ffc0cb", plum: "#dda0dd", powderblue: "#b0e0e6", purple: "#800080",
  purple2: "#7f007f", purple3: "#a020f0", rebeccapurple: "#663399", red: "#ff0000",
  rosybrown: "#bc8f8f", royalblue: "#4169e1", saddlebrown: "#8b4513", salmon: "#fa8072",
  sandybrown: "#f4a460", seagreen: "#2e8b57", seashell: "#fff5ee", sienna: "#a0522d",
  silver: "#c0c0c0", skyblue: "#87ceeb", slateblue: "#6a5acd", slategray: "#708090",
  slategrey: "#708090", snow: "#fffafa", springgreen: "#00ff7f", steelblue: "#4682b4",
  tan: "#d2b48c", teal: "#008080", thistle: "#d8bfd8", tomato: "#ff6347",
  turquoise: "#40e0d0", violet: "#ee82ee", wheat: "#f5deb3", white: "#ffffff",
  whitesmoke: "#f5f5f5", yellow: "#ffff00", yellowgreen: "#9acd32",
};

const HEX_RE = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const NUM = "-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";
const PCT = `${NUM}%`;
const CHANNEL = `(?:${NUM}|${PCT})`;
const SEP = "(?:\\s*,\\s*|\\s+)";
const ALPHA = "(?:[01]|[01]?\\.\\d+|\\d+(?:\\.\\d+)?%)";
const RGB_RE = new RegExp(
  `^rgba?\\(\\s*(${CHANNEL})${SEP}(${CHANNEL})${SEP}(${CHANNEL})(?:\\s*[,/]\\s*(${ALPHA}))?\\s*\\)$`,
  "i",
);
const HSL_RE = new RegExp(
  `^hsla?\\(\\s*(${NUM})(?:deg)?${SEP}(${PCT})${SEP}(${PCT})(?:\\s*[,/]\\s*(${ALPHA}))?\\s*\\)$`,
  "i",
);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rnd2(value: number): number {
  return Math.round(value * 100) / 100;
}

function channel(value: string): number {
  const num = Number.parseFloat(value);
  return clamp(value.endsWith("%") ? (num / 100) * 255 : num, 0, 255);
}

function alpha(value: string | undefined): number {
  if (value === undefined) return 1;
  const num = Number.parseFloat(value);
  return clamp(value.endsWith("%") ? num / 100 : num, 0, 1);
}

function fromHex(hex: string): RgbaTuple | null {
  const digits = hex.replace("#", "");
  if (/^[0-9a-f]{3,4}$/i.test(digits)) {
    const [r, g, b, a] = Array.from(digits, (ch) => Number.parseInt(ch, 16));
    return [r * 17, g * 17, b * 17, a === undefined ? 1 : (a * 17) / 255];
  }
  if (/^[0-9a-f]{6}$/i.test(digits)) {
    return [
      Number.parseInt(digits.slice(0, 2), 16),
      Number.parseInt(digits.slice(2, 4), 16),
      Number.parseInt(digits.slice(4, 6), 16),
      1,
    ];
  }
  if (/^[0-9a-f]{8}$/i.test(digits)) {
    return [
      Number.parseInt(digits.slice(0, 2), 16),
      Number.parseInt(digits.slice(2, 4), 16),
      Number.parseInt(digits.slice(4, 6), 16),
      Number.parseInt(digits.slice(6, 8), 16) / 255,
    ];
  }
  return null;
}

/** hsl2rgb：与 chroma-js 同一套公式，保留小数（最终由 rgb()/css() 再舍入）。 */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const t2 = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const t1 = 2 * l - t2;
  const out: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    let t = h / 360 + [1 / 3, 0, -1 / 3][i];
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (6 * t < 1) out.push(t1 + (t2 - t1) * 6 * t);
    else if (2 * t < 1) out.push(t2);
    else if (3 * t < 2) out.push(t1 + (t2 - t1) * (2 / 3 - t) * 6);
    else out.push(t1);
  }
  return [out[0] * 255, out[1] * 255, out[2] * 255];
}

/** CSS 颜色的最小不可变表示；方法名与 chroma Color 对齐，便于直接替换调用点。 */
export class CssColor {
  constructor(private readonly rgbaValue: RgbaTuple) {}

  static fromRgba(r: number, g: number, b: number, a = 1): CssColor {
    return new CssColor([clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp(a, 0, 1)]);
  }

  /** 未舍入的 [r, g, b, a]，供渐变插值使用。 */
  values(): RgbaTuple {
    return [this.rgbaValue[0], this.rgbaValue[1], this.rgbaValue[2], this.rgbaValue[3]];
  }

  alpha(): number {
    return this.rgbaValue[3];
  }

  /** 四舍五入后的 [r, g, b, a]，与 chroma.rgba() 一致。 */
  rgba(): RgbaTuple {
    return [Math.round(this.rgbaValue[0]), Math.round(this.rgbaValue[1]), Math.round(this.rgbaValue[2]), this.alpha()];
  }

  rgb(): [number, number, number] {
    const [r, g, b] = this.rgba();
    return [r, g, b];
  }

  /** 保留小数的 [h, s, l, a]；灰色的色相为 NaN（调用方已用 safeNum 兜底）。 */
  hsl(): [number, number, number, number] {
    const [r, g, b, a] = this.rgbaValue;
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const min = Math.min(rn, gn, bn);
    const max = Math.max(rn, gn, bn);
    const l = (max + min) / 2;
    let h = Number.NaN;
    let s = 0;
    if (max !== min) {
      s = l < 0.5 ? (max - min) / (max + min) : (max - min) / (2 - max - min);
      if (rn === max) h = (gn - bn) / (max - min);
      else if (gn === max) h = 2 + (bn - rn) / (max - min);
      else h = 4 + (rn - gn) / (max - min);
      h *= 60;
      if (h < 0) h += 360;
    }
    return [h, s, l, a];
  }

  css(mode: "rgb" | "hsl" = "rgb"): string {
    const a = this.alpha();
    if (mode === "hsl") {
      const [h, s, l] = this.hsl();
      const parts = [`${rnd2(h || 0)}deg`, `${rnd2(s * 100)}%`, `${rnd2(l * 100)}%`];
      if (a < 1) parts.push(`/ ${a}`);
      return `hsl(${parts.join(" ")})`;
    }
    const [r, g, b] = this.rgba();
    const parts = [`${r}`, `${g}`, `${b}`];
    if (a < 1) parts.push(`/ ${a}`);
    return `rgb(${parts.join(" ")})`;
  }
}

/** 解析 CSS 颜色字符串；无法识别时返回 null（不抛异常，调用方直接判空）。 */
export function parseColor(text: string): CssColor | null {
  if (typeof text !== "string") return null;
  const value = text.trim().toLowerCase();
  if (!value) return null;
  if (value === "transparent") return new CssColor([0, 0, 0, 0]);

  const hex = HEX_RE.exec(value);
  if (hex) {
    const rgba = fromHex(hex[1]);
    return rgba ? new CssColor(rgba) : null;
  }

  const rgb = RGB_RE.exec(value);
  if (rgb) {
    return CssColor.fromRgba(channel(rgb[1]), channel(rgb[2]), channel(rgb[3]), alpha(rgb[4]));
  }

  const hsl = HSL_RE.exec(value);
  if (hsl) {
    const [r, g, b] = hslToRgb(
      Number.parseFloat(hsl[1]),
      clamp(Number.parseFloat(hsl[2]) / 100, 0, 1),
      clamp(Number.parseFloat(hsl[3]) / 100, 0, 1),
    );
    // chroma 的 css2rgb 在 hsl→rgb 后会取整，后续 hsl()/渐变都基于整数通道
    return CssColor.fromRgba(Math.round(r), Math.round(g), Math.round(b), alpha(hsl[4]));
  }

  const named = NAMED_COLORS[value];
  if (named) {
    const rgba = fromHex(named);
    return rgba ? new CssColor(rgba) : null;
  }
  return null;
}

/**
 * 两色线性插值，等价于 chroma.scale([a, b]).domain([0, 100]) 取 t：
 * 默认在 sRGB 空间插值通道，alpha 同样线性过渡，最后裁剪到合法范围。
 */
export function mixColors(from: CssColor, to: CssColor, t: number): CssColor {
  const a = from.values();
  const b = to.values();
  return CssColor.fromRgba(
    a[0] + t * (b[0] - a[0]),
    a[1] + t * (b[1] - a[1]),
    a[2] + t * (b[2] - a[2]),
    a[3] + t * (b[3] - a[3]),
  );
}
