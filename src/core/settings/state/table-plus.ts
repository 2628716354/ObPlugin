/** 「表格增强」设置分片：全局默认开关，改动立即保存并触发阅读视图重渲染 */
import type { SettingsContext } from "./types";

export interface TablePlusState {
  tablePlusEnabled: boolean;
  tablePlusZebra: boolean;
  tablePlusThreeLine: boolean;
  tablePlusCompact: boolean;
  tablePlusSticky: boolean;
  tablePlusFreeze: boolean;
  persistTablePlus(): void;
}

export function createTablePlusState(ctx: SettingsContext): TablePlusState {
  const settings = ctx.plugin.settings.tablePlus;
  return {
    tablePlusEnabled: settings.enabled,
    tablePlusZebra: settings.zebra,
    tablePlusThreeLine: settings.threeLine,
    tablePlusCompact: settings.compact,
    tablePlusSticky: settings.stickyHeader,
    tablePlusFreeze: settings.freezeFirstColumn,

    persistTablePlus(): void {
      ctx.plugin.settings.tablePlus = {
        enabled: this.tablePlusEnabled,
        zebra: this.tablePlusZebra,
        threeLine: this.tablePlusThreeLine,
        compact: this.tablePlusCompact,
        stickyHeader: this.tablePlusSticky,
        freezeFirstColumn: this.tablePlusFreeze,
      };
      void ctx.plugin.saveSettings();
      // 全局默认变了，重绘已打开的阅读视图；post processor 会按新签名重新应用 class
      for (const leaf of ctx.plugin.app.workspace.getLeavesOfType("markdown")) {
        const preview = (leaf.view as { previewMode?: { rerender?: (full?: boolean) => void } }).previewMode;
        preview?.rerender?.();
      }
    },
  };
}
