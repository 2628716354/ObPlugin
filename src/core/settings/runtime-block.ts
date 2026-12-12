/**
 * 「运行时管理」通用块：标题 + 若干运行时行（行尾固定图标 + 展开面板）+ 进度条。
 *
 * ACP 运行时（Wiki 卡片）与 AnyToMd 转换器共用这一套 DOM 结构，各自只提供
 * 展示用的绑定表达式与自己的按钮 HTML，业务逻辑不进这里。
 *
 * 行的布局：`[单选] 名称 (?) [状态胶囊] ……… [打开目录] [更新 / 下载] [展开 ▾]`。
 * 说明文字不再平铺，收进名称后的 `?`；次要动作收进行尾的浮层（core/ui/popover）。
 */
import { renderPopover } from "../ui/popover";
import { escapeAttr } from "./setting-row";

/** 运行时行用到的图标，只写一次；新增图标直接加在这里 */
export const RUNTIME_ICONS = {
  folder: `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h4l2 2h6a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>`,
  test: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8Z"/>
          </svg>`,
  trash: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>
          </svg>`,
  download: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3v12M12 15l4-4M12 15l-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>
          </svg>`,
  update: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9"/>
            <path d="M12 16V8M12 8l-3 3M12 8l3 3"/>
          </svg>`,
  // 数据/模型：圆柱体 + 落盘箭头，表示「下载离线模型」
  models: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <ellipse cx="10" cy="6" rx="6" ry="2.5"/>
            <path d="M4 6v9c0 1.4 2.7 2.5 6 2.5 1 0 2-.1 2.8-.3"/>
            <path d="M16 6v9"/>
            <path d="M17 20v-6M17 20l-2.5-2.5M17 20l2.5-2.5"/>
          </svg>`,
  // 展开 / 收起动作面板：向下箭头，展开后由 CSS 旋转 180°
  expand: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6"/>
          </svg>`,
} as const;

/** 行内图标按钮：和运行时行里的动作按钮保持同一套尺寸与提示 */
export interface RuntimeIconButton {
  icon: string;
  /** 悬浮提示与读屏文案 */
  tip: string;
  onClick: string;
  /** 显示条件（Alpine 表达式），不传则一直显示 */
  show?: string;
  /** 禁用条件（Alpine 表达式） */
  disabled?: string;
  /** 危险动作（删除 / 卸载）：图标标红，提醒不可撤销 */
  danger?: boolean;
}

export function runtimeIconButton(options: RuntimeIconButton): string {
  const show = options.show ? `\n          x-show="${escapeAttr(options.show)}"` : "";
  const disabled = options.disabled
    ? `\n          x-bind:disabled="${escapeAttr(options.disabled)}"`
    : "";
  const cls = options.danger ? "obplugin-icon-btn obplugin-icon-btn--danger" : "obplugin-icon-btn";
  // 颜色直接写在元素上：插件样式表由 Obsidian 缓存，改 styles.css 后不重载插件不生效，
  // 危险动作不该依赖这份缓存
  const style = options.danger ? `\n          style="color: var(--text-error)"` : "";
  return `<button
          class="${cls}"${style}
          type="button"
          data-tip="${escapeAttr(options.tip)}"${show}${disabled}
          x-on:click="${escapeAttr(options.onClick)}"
        >
          ${options.icon}
          <span class="obplugin-sr-only">${options.tip}</span>
        </button>`;
}

export interface RuntimeMoreButton {
  icon: string;
  /** 面板里的文字标签（不是纯图标，鼠标不用猜） */
  label: string;
  onClick: string;
  /** 显示条件（Alpine 表达式），不传则一直显示 */
  show?: string;
  /** 禁用条件（Alpine 表达式） */
  disabled?: string;
  /** 危险动作（移除 / 卸载）：文字标红 */
  danger?: boolean;
}

/** 展开面板里的一项：图标 + 文字标签 */
export function runtimeMoreButton(options: RuntimeMoreButton): string {
  const show = options.show ? `\n            x-show="${escapeAttr(options.show)}"` : "";
  const disabled = options.disabled
    ? `\n            x-bind:disabled="${escapeAttr(options.disabled)}"`
    : "";
  const cls = options.danger
    ? "obplugin-runtime-more-item obplugin-runtime-more-item--danger"
    : "obplugin-runtime-more-item";
  // 危险态只用 class、不写内联颜色：禁用时要靠 styles.css 把它压回灰色（内联会盖掉）
  return `<button
            class="${cls}"${show}${disabled}
            type="button"
            x-on:click="${escapeAttr(options.onClick)}"
          >
            ${options.icon}
            <span>${options.label}</span>
          </button>`;
}

export interface RuntimeRowOptions {
  /** 行 id：用于生成浮层的唯一 popover id（同一卡片内不可重复） */
  id: string;
  title: string;
  /** 行说明：正常行收进名称后的 `?`（data-tip）；置灰行仍平铺在名称下方 */
  help?: string;
  /** 状态胶囊的文案（Alpine 表达式，如 anydoc.statusText） */
  statusText: string;
  /** 状态胶囊的 data-state 表达式；`installed` 为绿色 */
  statusState?: string;
  /** 状态文案是字面量而不是表达式 */
  statusLiteral?: boolean;
  /** 左侧单选（ACP 里选择用哪个运行时） */
  radio?: { name: string; value: string; model: string; onChange: string };
  /** 左侧多选（AnyToMd 里勾选参与转换的转换器，模型是数组） */
  checkbox?: { value: string; model: string; onChange: string };
  /** 行尾固定图标：打开目录 + 检查更新 / 下载，用 runtimeIconButton 拼 */
  primary?: string;
  /** 展开面板里的其余动作，用 runtimeMoreButton 拼 */
  more?: string;
  /** 置灰行（尚未支持的运行时）：没有 `?`、没有行尾图标 */
  muted?: boolean;
}

/** 一行运行时：`[单选] 名称 ? 胶囊 ……… 主图标 + 展开面板` */
export function runtimeRow(options: RuntimeRowOptions): string {
  const state = !options.statusState
    ? ""
    : options.statusLiteral
      ? ` data-state="${escapeAttr(options.statusState)}"`
      : `\n        x-bind:data-state="${escapeAttr(options.statusState)}"`;
  const status = options.statusLiteral
    ? `<span class="obplugin-acp-status"${state}>${options.statusText}</span>`
    : `<span
        class="obplugin-acp-status"${state}
        x-text="${escapeAttr(options.statusText)}"
      ></span>`;

  // 置灰行（尚未支持的运行时）：保持原样——说明平铺，没有 ? 与右侧图标
  if (options.muted) {
    return `
    <div class="obplugin-runtime-row obplugin-runtime-row--muted">
      <div class="obplugin-runtime-main">
        <span class="obplugin-runtime-text">
          <span class="obplugin-row-title">${options.title}</span>
          <span class="obplugin-runtime-desc">${options.help ?? ""}</span>
        </span>
      </div>
      ${status}
    </div>`;
  }

  const help = options.help
    ? `\n        <span class="obplugin-help" data-tip="${escapeAttr(options.help)}">?</span>`
    : "";
  const main = options.checkbox
    ? `<label class="obplugin-runtime-main">
          <input
            type="checkbox"
            value="${escapeAttr(options.checkbox.value)}"
            x-model="${escapeAttr(options.checkbox.model)}"
            x-on:change="${escapeAttr(options.checkbox.onChange)}"
          />
          <span class="obplugin-row-title">${options.title}</span>
        </label>`
    : options.radio
      ? `<label class="obplugin-runtime-main">
          <input
            type="radio"
            name="${escapeAttr(options.radio.name)}"
            value="${escapeAttr(options.radio.value)}"
            x-model="${escapeAttr(options.radio.model)}"
            x-on:change="${escapeAttr(options.radio.onChange)}"
          />
          <span class="obplugin-row-title">${options.title}</span>
        </label>`
      : `<div class="obplugin-runtime-main">
          <span class="obplugin-row-title">${options.title}</span>
        </div>`;
  const primary = options.primary ? `\n        ${options.primary}` : "";
  /**
   * 行尾「展开」：触发按钮 + 浮层都由 core/ui/popover 统一产出，
   * 开合与「点外部 / Esc 收起」交给原生 Popover，样式红线也收在组件里。
   */
  const popover = options.more
    ? renderPopover({
        id: options.id,
        icon: RUNTIME_ICONS.expand,
        label: "更多操作",
        content: options.more,
      })
    : null;
  const more = popover ? `\n        ${popover.toggle}\n        ${popover.panel}` : "";

  return `
    <div class="obplugin-runtime-row">
      <div class="obplugin-runtime-lead">
        ${main}${help}
        ${status}
      </div>
      <span class="obplugin-runtime-actions">${primary}${more}
      </span>
    </div>`;
}

export interface RuntimeProgressOptions {
  /** 显示条件（Alpine 表达式） */
  visible: string;
  /** 进度条宽度的样式绑定（Alpine 表达式） */
  style: string;
  /** 进度文案字段（Alpine 表达式） */
  text: string;
  /** 可取消时给出取消按钮的显示条件与回调 */
  cancel?: { show: string; onClick: string };
}

/** 进度条：所有运行时共用一条，装在不同卡片里靠字段名区分 */
export function runtimeProgress(options: RuntimeProgressOptions): string {
  const cancel = options.cancel
    ? `
        <button
          class="obplugin-btn obplugin-btn--small obplugin-btn--secondary"
          type="button"
          x-show="${escapeAttr(options.cancel.show)}"
          x-on:click="${escapeAttr(options.cancel.onClick)}"
        >取消</button>`
    : "";
  return `
    <div class="obplugin-runtime-progress" x-show="${escapeAttr(options.visible)}">
      <div class="obplugin-progress-track">
        <div class="obplugin-progress-fill" x-bind:style="${escapeAttr(options.style)}"></div>
      </div>
      <div class="obplugin-progress-row">
        <span class="obplugin-progress-text" x-text="${escapeAttr(options.text)}"></span>${cancel}
      </div>
    </div>`;
}

export interface RuntimeSectionOptions {
  title: string;
  desc?: string;
  /** 标题行右侧的额外控件（如 ACP 启用开关） */
  aside?: string;
  rows: string[];
  progress?: RuntimeProgressOptions;
  /** 整块内容的显示条件（如 ACP 未启用时隐藏） */
  show?: string;
  /** 进度条下方的补充说明（原样插入，自己带 class 与 x-show） */
  footer?: string;
}

/** 完整的「运行时管理」区块：分区标题 + 行列表 + 进度条 */
export function runtimeSection(options: RuntimeSectionOptions): string {
  const aside = options.aside ? `\n      ${options.aside}` : "";
  const desc = options.desc ? `\n        <div class="obplugin-card-desc">${options.desc}</div>` : "";
  const body = [
    ...options.rows,
    options.progress ? runtimeProgress(options.progress) : "",
    options.footer ? `\n    ${options.footer}` : "",
  ]
    .filter((part) => part.length > 0)
    .join("\n");
  const show = options.show ? ` x-show="${escapeAttr(options.show)}"` : "";

  return `
    <div class="obplugin-section-head">
      <div class="obplugin-section-head-text">
        <div class="obplugin-section-title">${options.title}</div>${desc}
      </div>${aside}
    </div>

    <div${show}>${body}
    </div>`;
}
