/**
 * 样式设置面板的宿主装配：弹窗与侧边栏视图共用同一份能力映射。
 *
 * 面板只依赖 `PanelHost` 接口；这里把它接到 `StyleSettingsRuntime`，
 * 避免两处入口各抄一遍十几个方法导致某一侧漏接新能力。
 */
import type { App } from "obsidian";
import type { StyleSection } from "../core/types";
import type { StyleSettingsRuntime } from "../runtime-types";
import type { PanelHost } from "./panel";

export function createPanelHost(
  app: App,
  runtime: StyleSettingsRuntime,
  openPreview: (sections: StyleSection[]) => void,
): PanelHost {
  return {
    app,
    store: runtime.store,
    getCSSVar: (id) => runtime.getCSSVar(id),
    importValues: (values) => runtime.importValues(values),
    rerenderPanels: () => runtime.rerenderPanels(),
    openPreview,
    getSchemes: () => runtime.schemes,
    reloadSchemes: () => runtime.reloadSchemes(),
    saveScheme: (name) => runtime.saveScheme(name),
    createScheme: (name, values) => runtime.createScheme(name, values),
    updateScheme: (id, name, values) => runtime.updateScheme(id, name, values),
    deleteScheme: (id) => runtime.deleteScheme(id),
    applyScheme: (id) => runtime.applyScheme(id),
    getGridColumns: () => runtime.getGridColumns(),
    setGridColumns: (columns) => runtime.setGridColumns(columns),
  };
}
