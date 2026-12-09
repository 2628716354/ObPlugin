/**
 * 紧凑参数器的 ⓘ 悬浮提示（自研）。
 *
 * 为什么不用原生 `title`：浏览器原生提示要悬停约 1 秒才出，用户反馈“浮半天才
 * 有文本”；也不用 `aria-label`：Obsidian 会为它再生成一层自己的 tooltip，
 * 残留到鼠标离开之后。这里自己做：悬停 60ms 即出、支持多行（描述 + 默认值）、
 * 越界自动翻转、离开 / 点击别处 / 滚动 / Esc 立即销毁。
 */
import { setIcon } from "obsidian";

const TIP_CLASS = "obplugin-tooltip";
/** 迟一点再出：鼠标快速划过一串 ⓘ 时不会闪 */
const SHOW_DELAY = 60;

/**
 * 在 `parent` 末尾追加一个 ⓘ 图标，悬停显示 `lines`（第一行是描述，其余是默认值）。
 * `lines` 全空时不渲染图标。
 */
export function addInfoIcon(parent: HTMLElement, lines: string[]): void {
  const rows = lines.map((line) => line.trim()).filter((line) => line.length > 0);
  if (!rows.length) return;

  const icon = parent.createSpan({ cls: "obplugin-setting-info" });
  icon.tabIndex = 0;
  setIcon(icon, "info");

  const doc = icon.ownerDocument;
  const win = doc.defaultView ?? window;
  let timer = 0;
  let tip: HTMLElement | null = null;

  const detach = (): void => {
    if (tip) {
      tip.remove();
      tip = null;
    }
    doc.removeEventListener("mousedown", hide, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    win.removeEventListener("scroll", hide, true);
    win.removeEventListener("resize", hide);
  };

  const hide = (): void => {
    win.clearTimeout(timer);
    timer = 0;
    detach();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") hide();
  };

  const show = (): void => {
    if (tip || !icon.isConnected) return;
    const el = doc.createElement("div");
    el.className = TIP_CLASS;
    rows.forEach((line, index) => {
      const row = doc.createElement("div");
      row.className = index === 0 ? "obplugin-tooltip-text" : "obplugin-tooltip-meta";
      row.textContent = line;
      el.appendChild(row);
    });
    doc.body.appendChild(el);
    tip = el;

    // 先挂上去再量尺寸，然后定位：优先下方，放不下翻到上方，水平方向夹在视口内。
    const anchor = icon.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const margin = 6;
    const maxLeft = Math.max(8, win.innerWidth - box.width - 8);
    const left = Math.min(Math.max(8, anchor.left + anchor.width / 2 - box.width / 2), maxLeft);
    let top = anchor.bottom + margin;
    if (top + box.height > win.innerHeight - 8) top = anchor.top - box.height - margin;
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(Math.max(8, top))}px`;

    doc.addEventListener("mousedown", hide, true);
    doc.addEventListener("keydown", onKeyDown, true);
    win.addEventListener("scroll", hide, true);
    win.addEventListener("resize", hide);
  };

  const schedule = (): void => {
    hide();
    timer = win.setTimeout(show, SHOW_DELAY);
  };

  icon.addEventListener("mouseenter", schedule);
  icon.addEventListener("mouseleave", hide);
  icon.addEventListener("focus", schedule);
  icon.addEventListener("blur", hide);
}
