/**
 * 样式设置 UI 依赖的运行时契约。
 *
 * 之前 `ui/` 直接 `import type { StyleSettingsRuntime } from "../runtime"`，而 runtime 为了注册
 * 视图又 value-import `ui/view`，`view → panel-host → runtime` 形成类型回边。把面板需要的
 * 成员抽到这里后，runtime 只负责实现，UI 不再引用 runtime.ts。
 */
import type { CssVarValues, StyleSettingsStore } from "./core/manager";
import type { StyleScheme } from "./core/schemes";
import type { SettingValues, StyleIssue, StyleSection } from "./core/types";

export interface StyleSettingsPanelLike {
  setSettings(sections: StyleSection[], issues: StyleIssue[]): void;
  rerender(): void;
}

export interface StyleSettingsRuntime {
  readonly store: StyleSettingsStore;
  schemes: StyleScheme[];
  getCSSVar(id: string): CssVarValues;
  importValues(values: SettingValues): void;
  rerenderPanels(): void;
  registerPanel(panel: StyleSettingsPanelLike): void;
  unregisterPanel(panel: StyleSettingsPanelLike): void;
  getGridColumns(): number;
  setGridColumns(columns: number): void;
  reloadSchemes(): Promise<void>;
  saveScheme(rawName: string): Promise<StyleScheme | null>;
  createScheme(rawName: string, rawValues: SettingValues): Promise<StyleScheme | null>;
  updateScheme(id: string, rawName: string, values: SettingValues): Promise<StyleScheme | null>;
  deleteScheme(id: string): Promise<void>;
  applyScheme(id: string): boolean;
}
