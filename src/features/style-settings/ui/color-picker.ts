/**
 * 自研取色面板（不依赖 Pickr）。
 *
 * 为什么手搓：`@simonwep/pickr` 依赖 `container: body` + CSS 过渡 + 自己的
 * 「点外部就收起」判断，在主题/弹窗层叠环境里反复出现「点了色块没反应」。
 * 这里只用固定定位 + 同步显隐 + 文档级指针事件，行为完全确定：
 * - 面板每次都新建、挂到 `document.body`，`display` 直接切换，没有 opacity 过渡
 * - 拖动饱和度 / 色相 / 透明度用文档级 pointermove，不依赖 setPointerCapture
 * - 打开即聚焦 hex 输入框，Esc / 点别处 / 滚动 / 缩放都会立即关闭
 * - 关闭时移除全部监听器；弹窗关闭再用 `closeColorPickers()` 兜底清理
 */
import { parseColor as parseCssColor } from "../core/color";
import { label } from "../core/locale";
import { attachTooltip } from "../../../core/ui/tooltip";

export interface ColorPickerOptions {
  /** 初始颜色（非法值按黑色处理） */
  color: string;
  /** 是否允许调透明度（写 8 位 hex） */
  opacity?: boolean;
  /** 预设色板 */
  swatches?: string[];
  /** 点「确定」时回传 `#rrggbb` / `#rrggbbaa` */
  onSave: (hex: string) => void;
}

export interface ColorPickerHandle {
  close(): void;
  destroy(): void;
}

const OPEN = new Set<{ panel: HTMLElement; close: () => void }>();

/** 兜底清理：弹窗 / 视图关闭时调用，避免面板挂在 body 上变成幽灵 */
export function closeColorPickers(doc?: Document): void {
  for (const entry of Array.from(OPEN)) {
    if (!doc || entry.panel.ownerDocument === doc) entry.close();
  }
}

type Rgb = { r: number; g: number; b: number; a: number };

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function parseColor(text: string): Rgb {
  const color = parseCssColor(text);
  if (!color) return { r: 0, g: 0, b: 0, a: 1 };
  const [r, g, b, a] = color.rgba();
  return { r, g, b, a: clamp01(a) };
}

/** 只接受 #rgb / #rgba / #rrggbb / #rrggbbaa（# 可省略） */
function parseHex(text: string): Rgb | null {
  const value = text.trim();
  if (!/^#?[0-9a-f]{3,8}$/i.test(value)) return null;
  if (![3, 4, 6, 8].includes(value.replace("#", "").length)) return null;
  const rgb = parseColor(value.startsWith("#") ? value : `#${value}`);
  return rgb;
}

function rgbToHsv(rgb: Rgb, fallbackHue: number): { h: number; s: number; v: number } {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  // 灰色没有色相：保留上一次的色相，否则拖到灰度时色相条会突然跳回红色
  let h = fallbackHue;
  if (delta > 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s;
  const hh = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 1) [r, g, b] = [c, x, 0];
  else if (hh < 2) [r, g, b] = [x, c, 0];
  else if (hh < 3) [r, g, b] = [0, c, x];
  else if (hh < 4) [r, g, b] = [0, x, c];
  else if (hh < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function hex2(value: number): string {
  const part = Math.round(Math.min(255, Math.max(0, value)));
  return part.toString(16).padStart(2, "0");
}

function toHex(rgb: { r: number; g: number; b: number }, alpha: number, withAlpha: boolean): string {
  const base = `#${hex2(rgb.r)}${hex2(rgb.g)}${hex2(rgb.b)}`;
  return withAlpha && alpha < 0.999 ? `${base}${hex2(alpha * 255)}` : base;
}

function make<T extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: T,
  className?: string,
  parent?: HTMLElement,
): HTMLElementTagNameMap[T] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (parent) parent.appendChild(el);
  return el;
}

export function openColorPicker(
  anchor: HTMLElement,
  options: ColorPickerOptions,
): ColorPickerHandle {
  const doc = anchor.ownerDocument;
  const win = doc.defaultView ?? window;
  closeColorPickers(doc);

  const allowAlpha = Boolean(options.opacity);
  const initial = parseColor(options.color);
  const hsv = rgbToHsv(initial, 0);
  let h = hsv.h;
  let s = hsv.s;
  let v = hsv.v;
  // 透明色（alpha=0）打开后如果保持 0，拖动饱和度 / 色相时预览依然是全透明，
  // 看起来就像「点了没反应」；这里从 1 起步，想半透明再去拉透明度。
  let alpha = allowAlpha && initial.a > 0.001 ? initial.a : 1;
  let closed = false;

  const panel = make(doc, "div", "obplugin-cp");
  panel.setAttribute("role", "dialog");

  const sv = make(doc, "div", "obplugin-cp-sv", panel);
  const svThumb = make(doc, "div", "obplugin-cp-thumb", sv);
  const sliders = make(doc, "div", "obplugin-cp-sliders", panel);
  const hue = make(doc, "div", "obplugin-cp-strip obplugin-cp-hue", sliders);
  const hueThumb = make(doc, "div", "obplugin-cp-thumb is-strip", hue);
  const alphaStrip = allowAlpha
    ? make(doc, "div", "obplugin-cp-strip obplugin-cp-alpha", sliders)
    : null;
  const alphaThumb = alphaStrip
    ? make(doc, "div", "obplugin-cp-thumb is-strip", alphaStrip)
    : null;

  const presetList = (options.swatches ?? [])
    .map((color) => color.trim())
    .filter((color, index, list) => color && list.indexOf(color) === index);
  const swatchRow = presetList.length ? make(doc, "div", "obplugin-cp-swatches", panel) : null;
  const swatchButtons: HTMLButtonElement[] = [];
  if (swatchRow) {
    presetList.forEach((color) => {
      const button = make(doc, "button", "obplugin-cp-swatch", swatchRow);
      button.type = "button";
      button.style.setProperty("--obplugin-swatch", color);
      attachTooltip(button, color);
      button.addEventListener("click", () => {
        const rgb = parseColor(color);
        const next = rgbToHsv(rgb, h);
        h = next.h;
        s = next.s;
        v = next.v;
        if (allowAlpha) alpha = rgb.a;
        render(true);
      });
      swatchButtons.push(button);
    });
  }

  const footer = make(doc, "div", "obplugin-cp-footer", panel);
  const preview = make(doc, "span", "obplugin-cp-preview", footer);
  const hexInput = make(doc, "input", "obplugin-cp-hex", footer);
  hexInput.type = "text";
  hexInput.spellcheck = false;
  hexInput.autocomplete = "off";
  const cancel = make(doc, "button", "obplugin-cp-btn", footer);
  cancel.type = "button";
  cancel.textContent = label("Cancel");
  const save = make(doc, "button", "obplugin-cp-btn mod-cta", footer);
  save.type = "button";
  save.textContent = label("Confirm");

  const currentHex = (): string => {
    const rgb = hsvToRgb(h, s, v);
    return toHex(rgb, alpha, allowAlpha);
  };

  const paintPreview = (): void => {
    const rgb = hsvToRgb(h, s, v);
    preview.style.setProperty(
      "--obplugin-swatch",
      `rgba(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)}, ${alpha})`,
    );
    if (alphaStrip && alphaThumb) {
      alphaStrip.style.setProperty(
        "--obplugin-alpha-from",
        `rgba(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)}, 0)`,
      );
      alphaStrip.style.setProperty(
        "--obplugin-alpha-to",
        `rgb(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)})`,
      );
      alphaThumb.style.left = `${alpha * 100}%`;
    }
    if (hueThumb) hueThumb.style.left = `${(h / 360) * 100}%`;
    svThumb.style.left = `${s * 100}%`;
    svThumb.style.top = `${(1 - v) * 100}%`;
    svThumb.style.background = currentHex();
    sv.style.setProperty("--obplugin-hue", `hsl(${h}, 100%, 50%)`);
    swatchButtons.forEach((button) => {
      button.classList.toggle("is-active", button.style.getPropertyValue("--obplugin-swatch").trim() === currentHex());
    });
  };

  const render = (syncInput: boolean): void => {
    paintPreview();
    // 拖动 / 点预设 / 程序化设色时强制同步输入框：即使它正聚焦，也不能留旧值
    // （输入框自身打字走 input 事件，只重绘预览，不会进这里）
    if (syncInput) {
      hexInput.value = currentHex();
      hexInput.classList.remove("is-invalid");
    }
  };

  const applyPointer = (kind: "sv" | "hue" | "alpha", event: PointerEvent): void => {
    if (kind === "sv") {
      const rect = sv.getBoundingClientRect();
      if (rect.width && rect.height) {
        s = clamp01((event.clientX - rect.left) / rect.width);
        v = 1 - clamp01((event.clientY - rect.top) / rect.height);
      }
    } else if (kind === "hue") {
      const rect = hue.getBoundingClientRect();
      if (rect.width) h = clamp01((event.clientX - rect.left) / rect.width) * 359.999;
    } else if (alphaStrip) {
      const rect = alphaStrip.getBoundingClientRect();
      if (rect.width) alpha = clamp01((event.clientX - rect.left) / rect.width);
    }
    render(true);
  };

  let drag: "sv" | "hue" | "alpha" | null = null;
  const onMove = (event: PointerEvent): void => {
    if (drag) applyPointer(drag, event);
  };
  const onUp = (): void => {
    drag = null;
  };
  doc.addEventListener("pointermove", onMove, true);
  doc.addEventListener("pointerup", onUp, true);
  doc.addEventListener("pointercancel", onUp, true);

  const startDrag = (kind: "sv" | "hue" | "alpha") => (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag = kind;
    applyPointer(kind, event);
  };
  sv.addEventListener("pointerdown", startDrag("sv"));
  hue.addEventListener("pointerdown", startDrag("hue"));
  alphaStrip?.addEventListener("pointerdown", startDrag("alpha"));

  hexInput.addEventListener("input", () => {
    const rgb = parseHex(hexInput.value);
    if (!rgb) {
      hexInput.classList.add("is-invalid");
      return;
    }
    hexInput.classList.remove("is-invalid");
    const next = rgbToHsv(rgb, h);
    h = next.h;
    s = next.s;
    v = next.v;
    if (allowAlpha) alpha = rgb.a;
    paintPreview();
  });
  hexInput.addEventListener("blur", () => {
    hexInput.value = currentHex();
    hexInput.classList.remove("is-invalid");
  });
  hexInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      // IME 选字时的 Enter 不能提交（Safari 事件顺序 bug 用 keyCode 229 兜底）
      if (event.isComposing || event.keyCode === 229) return;
      commit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });
  hexInput.addEventListener("focus", () => hexInput.select());

  const onDocDown = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (!target) return;
    if (panel.contains(target) || anchor.contains(target)) return;
    close();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  const onViewport = (): void => close();
  doc.addEventListener("pointerdown", onDocDown, true);
  doc.addEventListener("keydown", onKey, true);
  win.addEventListener("resize", onViewport);
  win.addEventListener("scroll", onViewport, true);

  function commit(): void {
    const rgb = parseHex(hexInput.value);
    if (rgb) {
      const next = rgbToHsv(rgb, h);
      h = next.h;
      s = next.s;
      v = next.v;
      if (allowAlpha) alpha = rgb.a;
    }
    const hex = currentHex();
    if (closed) return;
    close();
    options.onSave(hex);
  }

  function close(): void {
    if (closed) return;
    closed = true;
    doc.removeEventListener("pointermove", onMove, true);
    doc.removeEventListener("pointerup", onUp, true);
    doc.removeEventListener("pointercancel", onUp, true);
    doc.removeEventListener("pointerdown", onDocDown, true);
    doc.removeEventListener("keydown", onKey, true);
    win.removeEventListener("resize", onViewport);
    win.removeEventListener("scroll", onViewport, true);
    OPEN.delete(entry);
    if (anchor.getAttribute("data-picker-open") === "1") {
      anchor.removeAttribute("data-picker-open");
    }
    panel.remove();
  }

  const entry = { panel, close };

  save.addEventListener("click", (event) => {
    event.preventDefault();
    commit();
  });
  cancel.addEventListener("click", (event) => {
    event.preventDefault();
    close();
  });

  // 定位：默认贴在色块下方左对齐，放不下翻到上方，再夹进视口
  doc.body.appendChild(panel);
  const anchorRect = anchor.getBoundingClientRect();
  const box = panel.getBoundingClientRect();
  const margin = 6;
  let left = anchorRect.left;
  left = Math.max(8, Math.min(left, win.innerWidth - box.width - 8));
  let top = anchorRect.bottom + margin;
  if (top + box.height > win.innerHeight - 8) top = anchorRect.top - box.height - margin;
  top = Math.max(8, Math.min(top, win.innerHeight - box.height - 8));
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;

  OPEN.add(entry);
  anchor.setAttribute("data-picker-open", "1");
  render(true);
  // 同步聚焦：不用 requestAnimationFrame，弹窗环境里它不一定推进
  hexInput.focus();
  hexInput.select();

  return {
    close,
    destroy: close,
  };
}
