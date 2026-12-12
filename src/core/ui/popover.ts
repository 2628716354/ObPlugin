/**
 * 浮层组件：原生 Popover API（`popovertarget` + `popover`）负责开合，浏览器自带
 * 「点外部任意位置 / Esc 收起」的 light dismiss；定位交给 CSS anchor positioning。
 *
 * 红线：**不要给 `[popover]` 元素无条件写 `display`**（样式见 styles.css 的 `.obplugin-popover`）。
 * 那会盖掉浏览器对关闭态的 `display: none`，浮层会一直挂着，看起来就是「点旁边也关不掉」。
 */
import { escapeAttr } from "../settings/setting-row";

export interface PopoverOptions {
  /** 唯一 id：同一块面板内不可重复（各行的展开浮层用行 id 拼） */
  id: string;
  /** 触发按钮的图标（SVG 字符串） */
  icon: string;
  /** 触发按钮的读屏文案 */
  label: string;
  /** 浮层内容（一般是若干按钮） */
  content: string;
}

/** 返回成对的触发按钮与浮层 HTML，调用处原样拼进模板 */
export function renderPopover(options: PopoverOptions): { toggle: string; panel: string } {
  const anchor = `obplugin-popover-${options.id}`;
  const toggle = `<button
          type="button"
          class="obplugin-icon-btn obplugin-popover-toggle"
          popovertarget="${escapeAttr(anchor)}"
          style="anchor-name:--${escapeAttr(anchor)}"
        >
          ${options.icon}
          <span class="obplugin-sr-only">${options.label}</span>
        </button>`;
  const panel = `<div
          popover
          id="${escapeAttr(anchor)}"
          class="obplugin-popover"
          style="position-anchor:--${escapeAttr(anchor)}"
        >
          ${options.content}
        </div>`;
  return { toggle, panel };
}
