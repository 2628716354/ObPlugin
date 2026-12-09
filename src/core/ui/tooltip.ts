/**
 * 全局悬浮提示（基层组件）。
 *
 * 插件里所有「悬停出文字」的地方都必须走这里：设置面板的 `data-tip` 气泡、
 * 样式设置的 ⓘ 图标、对话面板按钮、颜色色块……不要再各自实现。
 *
 * 为什么不用 Obsidian 的 `setTooltip` / 原生 `title`：它们要悬停约 1 秒才出，
 * 用户反复抱怨「浮半天才有文本」；`aria-label` 还会让 Obsidian 再生成一层会
 * 残留的提示。这里自己做：悬停 `SHOW_DELAY` 毫秒即出、支持多行、越界翻转、
 * 离开 / 点击别处 / 滚动 / Esc 立即销毁。
 *
 * 每个文档（含 popout 窗口）共用一个提示节点，避免每次悬停都建 DOM。
 */
import { setIcon } from "obsidian";

export type TooltipContent = string | string[];

export interface TooltipOptions {
  /** 悬停多久后出现，默认 60ms（给快速划过一串图标留缓冲） */
  delay?: number;
}

const SHOW_DELAY = 60;
const TIP_CLASS = "obplugin-tooltip";
const TIP_ID = "obplugin-shared-tooltip";

interface Binding {
  content: TooltipContent;
  delay: number;
  enter: () => void;
  leave: () => void;
}

const bindings = new WeakMap<HTMLElement, Binding>();

interface DocTip {
  el: HTMLElement | null;
  timer: number;
  anchor: HTMLElement | null;
  detach: (() => void) | null;
}

const docs = new Map<Document, DocTip>();

function stateFor(doc: Document): DocTip {
  let state = docs.get(doc);
  if (!state) {
    state = { el: null, timer: 0, anchor: null, detach: null };
    docs.set(doc, state);
  }
  return state;
}

function winOf(doc: Document): Window {
  return doc.defaultView ?? window;
}

function isEmpty(content: TooltipContent): boolean {
  return Array.isArray(content)
    ? content.every((line) => !line.trim())
    : !content.trim();
}

/** 提示节点常驻 body，隐藏用 display，不用 opacity 过渡（动画不推进会看不见）。 */
function ensureTip(doc: Document): HTMLElement {
  const state = stateFor(doc);
  if (state.el?.isConnected) return state.el;
  const el = doc.createElement("div");
  el.className = TIP_CLASS;
  el.id = TIP_ID;
  el.setAttribute("role", "tooltip");
  el.style.display = "none";
  doc.body.appendChild(el);
  state.el = el;
  return el;
}

function fill(el: HTMLElement, content: TooltipContent): void {
  const doc = el.ownerDocument;
  el.textContent = "";
  const lines = (Array.isArray(content) ? content : content.split(/\r?\n/))
    .filter((line) => Boolean(line.trim()));
  lines.forEach((line, index) => {
    const row = doc.createElement("div");
    // 数组形式：第一行是主说明，其余是默认值（等宽小字）；字符串保留原样式
    row.className = Array.isArray(content) && index > 0
      ? "obplugin-tooltip-meta"
      : "obplugin-tooltip-text";
    row.textContent = line;
    el.appendChild(row);
  });
}

/** 先挂上去再量尺寸，然后定位：优先下方，放不下翻到上方，水平方向夹在视口内。 */
function place(el: HTMLElement, anchor: HTMLElement): void {
  const win = winOf(anchor.ownerDocument);
  el.style.display = "block";
  el.style.left = "0px";
  el.style.top = "0px";
  const a = anchor.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const margin = 6;
  let top = a.bottom + margin;
  if (top + box.height > win.innerHeight - 8) top = a.top - box.height - margin;
  top = Math.max(8, Math.min(top, win.innerHeight - box.height - 8));
  let left = a.left + a.width / 2 - box.width / 2;
  left = Math.max(8, Math.min(left, win.innerWidth - box.width - 8));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
}

function bindGlobal(doc: Document, state: DocTip): void {
  if (state.detach) return;
  const win = winOf(doc);
  const onHide = (): void => hideTooltip(doc);
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") hideTooltip(doc);
  };
  doc.addEventListener("pointerdown", onHide, true);
  doc.addEventListener("keydown", onKey, true);
  win.addEventListener("scroll", onHide, true);
  win.addEventListener("resize", onHide);
  state.detach = (): void => {
    doc.removeEventListener("pointerdown", onHide, true);
    doc.removeEventListener("keydown", onKey, true);
    win.removeEventListener("scroll", onHide, true);
    win.removeEventListener("resize", onHide);
  };
}

function show(anchor: HTMLElement): void {
  const binding = bindings.get(anchor);
  if (!binding || !anchor.isConnected || isEmpty(binding.content)) return;
  const doc = anchor.ownerDocument;
  const state = stateFor(doc);
  const el = ensureTip(doc);
  fill(el, binding.content);
  state.anchor = anchor;
  place(el, anchor);
  bindGlobal(doc, state);
}

/** 收起提示；传 doc 只收该窗口，不传收全部。 */
export function hideTooltip(doc?: Document): void {
  const targets = doc ? [doc] : Array.from(docs.keys());
  for (const target of targets) {
    const state = docs.get(target);
    if (!state) continue;
    if (state.timer) {
      winOf(target).clearTimeout(state.timer);
      state.timer = 0;
    }
    if (state.el) state.el.style.display = "none";
    state.anchor = null;
    state.detach?.();
    state.detach = null;
  }
}

/**
 * 给元素绑定悬浮提示（幂等：重复调用只更新内容，不会叠加监听器）。
 * 动态变化的文案（例如状态条数值）直接再调一次即可。
 */
export function attachTooltip(
  el: HTMLElement,
  content: TooltipContent,
  options: TooltipOptions = {},
): void {
  if (isEmpty(content)) return;
  const delay = options.delay ?? SHOW_DELAY;
  const existing = bindings.get(el);
  if (existing) {
    existing.content = content;
    existing.delay = delay;
    const state = stateFor(el.ownerDocument);
    if (state.anchor === el && state.el && state.el.style.display !== "none") {
      fill(state.el, content);
      place(state.el, el);
    }
    return;
  }

  const doc = el.ownerDocument;
  const state = stateFor(doc);

  const clearTimer = (): void => {
    if (state.timer) {
      winOf(doc).clearTimeout(state.timer);
      state.timer = 0;
    }
  };

  const enter = (): void => {
    const binding = bindings.get(el);
    if (!binding) return;
    if (state.anchor === el && state.el && state.el.style.display !== "none") return;
    clearTimer();
    if (state.anchor && state.anchor !== el) hideTooltip(doc);
    state.anchor = el;
    state.timer = winOf(doc).setTimeout(() => {
      state.timer = 0;
      show(el);
    }, binding.delay);
  };

  const leave = (): void => {
    if (state.anchor === el) hideTooltip(doc);
  };

  bindings.set(el, { content, delay, enter, leave });
  el.setAttribute("aria-describedby", TIP_ID);
  el.addEventListener("pointerenter", enter);
  el.addEventListener("pointerleave", leave);
  el.addEventListener("focus", enter);
  el.addEventListener("blur", leave);
  // 点自己本身时先收起，避免提示挡住刚弹出的面板
  el.addEventListener("pointerdown", () => hideTooltip(doc));
}

/** 解绑（元素复用时调用；元素直接销毁时监听器随之回收，无需手动解绑）。 */
export function detachTooltip(el: HTMLElement): void {
  const binding = bindings.get(el);
  if (!binding) return;
  const state = stateFor(el.ownerDocument);
  if (state.anchor === el) hideTooltip(el.ownerDocument);
  el.removeEventListener("pointerenter", binding.enter);
  el.removeEventListener("pointerleave", binding.leave);
  el.removeEventListener("focus", binding.enter);
  el.removeEventListener("blur", binding.leave);
  bindings.delete(el);
}

/**
 * 把容器里所有 `[data-tip]` 元素接上共享提示。模板字符串（Alpine 静态模板、
 * 各功能 settings-card）不用改结构，渲染后调一次即可；`title` 会被移除，
 * 否则浏览器原生提示会和自研提示同时出现。
 */
export function enhanceTooltips(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>("[data-tip]").forEach((el) => {
    const text = el.dataset.tip;
    if (!text) return;
    if (el.hasAttribute("title")) el.removeAttribute("title");
    attachTooltip(el, text);
  });
}

/** 在 `parent` 末尾追加一个 ⓘ 图标，悬停显示 `lines`（第一行描述，其余默认值）。 */
export function addInfoIcon(parent: HTMLElement, lines: string[]): HTMLElement | null {
  const rows = lines.map((line) => line.trim()).filter((line) => line.length > 0);
  if (!rows.length) return null;
  const icon = parent.createSpan({ cls: "obplugin-setting-info" });
  icon.tabIndex = 0;
  setIcon(icon, "info");
  attachTooltip(icon, rows);
  return icon;
}
