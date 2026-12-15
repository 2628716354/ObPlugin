/**
 * 设置卡片的「一行」：标题 + 可选 ⓘ 说明 + 控件 + 可选补充说明。
 *
 * 之前四张卡片各自手写这段 HTML（label / help / 控件），结构相同但顺序与缩进常有出入，
 * 改一次样式要改十几处。统一从这里生成；说明走真实换行（`data-tip` 是纯文本，写 `&#10;` 会原样显示）。
 */

export interface SettingRowOptions {
  title: string;
  /** 悬浮说明：数组每项一行；不传则不渲染 ⓘ */
  tip?: string | string[];
  /** 控件 HTML（input / select / button / 自定义块） */
  control: string;
  /** 标题与控件同一行（默认上下排列） */
  inline?: boolean;
  /** 控件下方的补充说明 */
  note?: string;
}

/** HTML 属性值转义：模板里拼 `data-tip`、`value` 等都要走这里 */
export function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * 悬浮说明的多行文本：数组每项一条，多条自动编号成 `1. / 2. / 3.`。
 * 各功能卡片的 help 与设置行的 tip 都走这里，长说明一眼能看出有几条。
 */
export function tipText(tip: string | string[] | undefined): string {
  if (!tip) return "";
  if (!Array.isArray(tip)) return tip;
  return tip.length > 1
    ? tip.map((line, index) => `${index + 1}. ${line}`).join("\n")
    : (tip[0] ?? "");
}

export function settingRow(options: SettingRowOptions): string {
  const tip = tipText(options.tip);
  const help = tip
    ? `<span class="obplugin-help" data-tip="${escapeAttr(tip)}">?</span>`
    : "";
  const note = options.note
    ? `<div class="obplugin-card-desc">${options.note}</div>`
    : "";
  return `
    <div class="obplugin-field${options.inline ? " obplugin-field--row" : ""}">
      <div class="obplugin-card-head">
        <span class="obplugin-row-title">${options.title}</span>${help}
      </div>
      ${options.control}${note ? `\n      ${note}` : ""}
    </div>`;
}

export interface SwitchRowOptions {
  title: string;
  /** 悬浮说明：数组每项一行；不传则不渲染 ⓘ */
  tip?: string | string[];
  /** Alpine x-model 绑定的设置字段 */
  model: string;
  /** Alpine x-on:change 处理器 */
  change: string;
  /** 控件下方的补充说明 */
  note?: string;
}

/** 开关行：标签 + 说明 + 悬浮提示，改动即时保存；各设置卡片共用 */
export function switchRow(options: SwitchRowOptions): string {
  return settingRow({
    title: options.title,
    tip: options.tip,
    note: options.note,
    inline: true,
    control: `<label class="obplugin-switch">
        <input type="checkbox" x-model="${escapeAttr(options.model)}" x-on:change="${escapeAttr(options.change)}" />
        <span class="obplugin-slider"></span>
      </label>`,
  });
}
