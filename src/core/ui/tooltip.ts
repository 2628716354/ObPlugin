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
 * 每个文档（含 popout 窗口）共用一个提示节点，**事件也只在文档上挂一套**（事件
 * 委托）。历史版本给每个图标绑 5 个监听（pointerenter/leave、focus/blur、
 * pointerdown），500 多项就是 2500 个监听；改为委托后每个文档固定 5 个。
 *
 * 提示节点常驻 body，隐藏用 display，不用 opacity 过渡（动画不推进会看不见）。
 */
import { setIcon } from "obsidian";

export type TooltipContent = string | string[];

/** 惰性内容：每次要显示时才求值（数量、状态这类会变的文案用它，避免先算后过期） */
export type TooltipContentSource = TooltipContent | (() => TooltipContent);

export interface TooltipOptions {
  /** 悬停多久后出现，默认 60ms（给快速划过一串图标留缓冲） */
  delay?: number;
}

const SHOW_DELAY = 60;
const TIP_CLASS = "obplugin-tooltip";
const TIP_ID = "obplugin-shared-tooltip";
/** 委托用的标记：事件冒泡到文档后靠它找回对应内容 */
const TIP_ATTR = "data-obplugin-tip";

interface Binding {
  content: TooltipContentSource;
  delay: number;
  /** 绑定时刻：刚插入的元素正好落在静止指针下时，浏览器会补一个 pointerover，借此抑制「自动弹出」 */
  createdAt: number;
}

interface DocTip {
  el: HTMLElement | null;
  timer: number;
  anchor: HTMLElement | null;
  /** 提示显示期间才挂的监听（Esc / 滚动 / 缩放） */
  detach: (() => void) | null;
  /** 委托监听是否已经挂到这个文档 */
  bound: boolean;
  /** 最近一次指针移动的时刻：用来区分「用户主动悬停」和「元素正好长在指针下面」 */
  lastMove: number;
  /** 最近一次操作是不是键盘（Tab）：只有键盘导航才允许由 focus 触发提示 */
  keyboardFocus: boolean;
}

const bindings = new WeakMap<HTMLElement, Binding>();
const docs = new Map<Document, DocTip>();

function stateFor(doc: Document): DocTip {
  let state = docs.get(doc);
  if (!state) {
    state = {
      el: null,
      timer: 0,
      anchor: null,
      detach: null,
      bound: false,
      lastMove: 0,
      keyboardFocus: false,
    };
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

/** 惰性内容在这里求值；返回空串 / 全空行视为无内容 */
function resolveContent(content: TooltipContentSource): TooltipContent {
  return typeof content === "function" ? content() : content;
}

/** 先挂上去再量尺寸，然后定位：优先下方，放不下翻到上方，水平方向夹在视口内。 */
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
    row.className = Array.isArray(content) && index > 0
      ? "obplugin-tooltip-meta"
      : "obplugin-tooltip-text";
    row.textContent = line;
    el.appendChild(row);
  });
}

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

function clearTimer(doc: Document, state: DocTip): void {
  if (state.timer) {
    winOf(doc).clearTimeout(state.timer);
    state.timer = 0;
  }
}

function show(anchor: HTMLElement): void {
  const binding = bindings.get(anchor);
  if (!binding || !anchor.isConnected) return;
  const content = resolveContent(binding.content);
  if (isEmpty(content)) return;
  const doc = anchor.ownerDocument;
  const state = stateFor(doc);
  const el = ensureTip(doc);
  fill(el, content);
  state.anchor = anchor;
  place(el, anchor);
  bindGlobal(doc, state);
}

/** 提示显示期间才需要这三个：Esc、滚动、缩放立刻收起 */
function bindGlobal(doc: Document, state: DocTip): void {
  if (state.detach) return;
  const win = winOf(doc);
  const onHide = (): void => hideTooltip(doc);
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") hideTooltip(doc);
  };
  doc.addEventListener("keydown", onKey, true);
  win.addEventListener("scroll", onHide, true);
  win.addEventListener("resize", onHide);
  state.detach = (): void => {
    doc.removeEventListener("keydown", onKey, true);
    win.removeEventListener("scroll", onHide, true);
    win.removeEventListener("resize", onHide);
  };
}

/** 事件委托：从任意事件目标找回带绑定的元素（跨 popout 窗口不用 instanceof） */
function bindingTarget(target: unknown): HTMLElement | null {
  const node = target as { closest?: (selector: string) => HTMLElement | null };
  if (!node || typeof node.closest !== "function") return null;
  const el = node.closest(`[${TIP_ATTR}]`);
  return el && bindings.has(el) ? el : null;
}

function enter(el: HTMLElement, fromPointer = true): void {
  const binding = bindings.get(el);
  if (!binding) return;
  const doc = el.ownerDocument;
  const state = stateFor(doc);
  if (state.anchor === el && state.el && state.el.style.display !== "none") return;
  clearTimer(doc, state);
  if (state.anchor && state.anchor !== el) hideTooltip(doc);
  state.anchor = el;
  state.timer = winOf(doc).setTimeout(() => {
    state.timer = 0;
    // 元素是刚渲染出来的、指针之后又没动过：浏览器补发的 pointerover 不算「用户主动悬停」
    // （键盘 focusin 不受此限，走 fromPointer=false）
    if (fromPointer && state.lastMove < binding.createdAt) return;
    show(el);
  }, binding.delay);
}

/** 每个文档只挂一次；事件目标可能是图标内部的 svg，用 closest 找回图标 */
function bindDelegates(doc: Document, state: DocTip): void {
  if (state.bound) return;
  state.bound = true;

  doc.addEventListener("pointermove", () => {
    stateFor(doc).lastMove = Date.now();
  }, true);
  // 只有「键盘导航」才该由 focus 触发提示：点按钮、开/关弹窗后浏览器都会把焦点
  // 还到某个元素上，那是顺带的焦点，弹提示就成了「一打开/一关闭自己冒出来」
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Tab") stateFor(doc).keyboardFocus = true;
  }, true);
  doc.addEventListener("pointerdown", () => {
    stateFor(doc).keyboardFocus = false;
  }, true);
  doc.addEventListener("pointerover", (event) => {
    const el = bindingTarget(event.target);
    if (el) enter(el);
  }, true);
  doc.addEventListener("pointerout", (event) => {
    const state = stateFor(doc);
    if (!state.anchor) return;
    const related = (event as PointerEvent).relatedTarget as Node | null;
    const tip = state.el;
    const fromAnchor = bindingTarget(event.target) === state.anchor;
    const fromTip = !!tip && event.target === tip;
    // 在锚点或提示内部移动都不收起；从锚点移进提示也要保持可见，
    // 这样放大工具用户能把鼠标移到提示上读完文字（WCAG 1.4.13 hoverable）。
    const inside = (parent: Node | null): boolean =>
      !!parent && !!related && parent.contains(related);
    if ((fromAnchor && inside(state.anchor)) || (fromTip && inside(tip))) return;
    if (fromAnchor && inside(tip)) return;
    if (fromAnchor || fromTip) hideTooltip(doc);
  }, true);
  doc.addEventListener("focusin", (event) => {
    // 只认键盘 Tab 导航带来的焦点；点击 / 弹窗开关导致的焦点归还一律不弹
    if (!stateFor(doc).keyboardFocus) return;
    const el = bindingTarget(event.target);
    if (el) enter(el, false);
  }, true);
  doc.addEventListener("focusout", (event) => {
    if (bindingTarget(event.target) === stateFor(doc).anchor) hideTooltip(doc);
  }, true);
  // 点别处先收起，避免提示挡住刚弹出的面板
  doc.addEventListener("pointerdown", () => hideTooltip(doc), true);
}

/** 收起提示；传 doc 只收该窗口，不传收全部。 */
export function hideTooltip(doc?: Document): void {
  const targets = doc ? [doc] : Array.from(docs.keys());
  for (const target of targets) {
    const state = docs.get(target);
    if (!state) continue;
    clearTimer(target, state);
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
  content: TooltipContentSource,
  options: TooltipOptions = {},
): void {
  // 惰性内容不能在这里求值（可能依赖稍后才就绪的状态），空判断留到 show()
  if (typeof content !== "function" && isEmpty(content)) return;
  const delay = options.delay ?? SHOW_DELAY;
  const doc = el.ownerDocument;
  const state = stateFor(doc);
  // 委托监听只在整个文档上挂一次，跟图标数量无关
  bindDelegates(doc, state);

  const existing = bindings.get(el);
  if (existing) {
    existing.content = content;
    existing.delay = delay;
    if (state.anchor === el && state.el && state.el.style.display !== "none") {
      const resolved = resolveContent(content);
      if (isEmpty(resolved)) {
        hideTooltip(doc);
      } else {
        fill(state.el, resolved);
        place(state.el, el);
      }
    }
    return;
  }

  bindings.set(el, { content, delay, createdAt: Date.now() });
  el.setAttribute(TIP_ATTR, "1");
  el.setAttribute("aria-describedby", TIP_ID);
}

/** 解绑（元素复用时调用；元素直接销毁时监听器随之回收，无需手动解绑）。 */
export function detachTooltip(el: HTMLElement): void {
  if (!bindings.has(el)) return;
  if (stateFor(el.ownerDocument).anchor === el) hideTooltip(el.ownerDocument);
  bindings.delete(el);
  el.removeAttribute(TIP_ATTR);
  el.removeAttribute("aria-describedby");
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
