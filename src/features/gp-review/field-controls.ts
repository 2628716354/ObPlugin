/**
 * GP复盘字段控件辅助：主界面「记一条」与流水弹窗编辑区共用同一套字段创建 / 取值逻辑。
 * 枚举用自研 Dropdown（空值显示「（未填）」），文本用 textarea。
 */
import { Dropdown } from "../../core/ui/dropdown";
import type { GpField } from "./types";

export type GpFieldControl = Dropdown | HTMLTextAreaElement;

export interface GpFieldControlOptions {
  rows?: number;
  placeholder?: string;
}

/** 在字段行里追加 label 与对应控件（枚举 / 文本），下拉并入 registry 供销毁 */
export function appendGpFieldControl(
  row: HTMLElement,
  field: GpField,
  registry: Dropdown[],
  options: GpFieldControlOptions = {},
): GpFieldControl {
  row.createEl("label", { text: field.label });
  if (field.type === "enum") {
    const select = new Dropdown(row);
    select.addOption("", "（未填）");
    for (const option of field.options) select.addOption(option, option);
    select.setValue("");
    registry.push(select);
    return select;
  }
  const textarea = row.createEl("textarea", {
    cls: "obplugin-textarea",
    attr: {
      rows: String(options.rows ?? 2),
      ...(options.placeholder ? { placeholder: options.placeholder } : {}),
    },
  });
  textarea.value = "";
  return textarea;
}

export function readGpFieldControl(control: GpFieldControl): string {
  return control instanceof Dropdown ? control.getValue() : control.value;
}

export function collectGpFieldControlValues(
  controls: ReadonlyMap<string, GpFieldControl>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [label, control] of controls) values[label] = readGpFieldControl(control);
  return values;
}

export function setGpFieldControlValue(control: GpFieldControl, value: string): void {
  if (control instanceof Dropdown) control.setValue(value);
  else control.value = value;
}

export function resetGpFieldControls(controls: ReadonlyMap<string, GpFieldControl>): void {
  for (const control of controls.values()) setGpFieldControlValue(control, "");
}

export function focusGpFieldControl(control: GpFieldControl): void {
  if (control instanceof Dropdown) control.buttonEl.focus({ preventScroll: true });
  else control.focus({ preventScroll: true });
}
