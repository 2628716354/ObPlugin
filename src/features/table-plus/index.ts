/**
 * 「表格增强」功能入口。
 *
 * - 阅读视图：MarkdownPostProcessor 增强原生 <table>；
 * - 命令：清除当前笔记所有表格的增强注释（只删注释行，不动表格正文）；
 * - 导出：见 export-meta.ts，PDF / EPUB 在渲染前按表格顺序注入 meta。
 *
 * 移动端可查看样式，但拖宽手柄与右键菜单只在非触屏桌面出现。
 */
import { Notice, TFile } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { errorMessage } from "../../core/errors";
import { locateAllTables, updateTableMeta } from "./core/source";
import { emptyTableMeta } from "./core/types";
import { tablePlusSettingsCard } from "./settings-card";
import { TableEnhancer } from "./view";

const CLEAR_COMMAND = "table-plus-clear-note";

function register(plugin: FeatureHost): FeatureRegistration {
  const enhancer = new TableEnhancer(plugin);
  plugin.registerMarkdownPostProcessor(enhancer.process);

  plugin.addCommand({
    id: CLEAR_COMMAND,
    name: "清除当前笔记的表格增强（保留表格内容）",
    callback: async () => {
      const file = plugin.app.workspace.getActiveFile();
      if (!file || !(file instanceof TFile)) {
        new Notice("请先打开一篇笔记");
        return;
      }
      try {
        let source = await plugin.app.vault.read(file);
        const tables = locateAllTables(source).filter((table) => table.commentLine >= 0);
        if (tables.length === 0) {
          new Notice("当前笔记没有表格增强配置");
          return;
        }
        // 从后往前替换，避免行号因删除注释而错位
        for (const table of [...tables].reverse()) {
          source = updateTableMeta(source, table, emptyTableMeta()).source;
        }
        await plugin.app.vault.modify(file, source);
        new Notice(`已清除 ${tables.length} 张表格的增强配置`);
      } catch (error) {
        new Notice(`清除失败：${errorMessage(error)}`, 8000);
      }
    },
  });

  return { dispose: () => undefined };
}

export const tablePlusFeature: FeatureModule = {
  id: "table-plus",
  name: "表格增强",
  register,
  settingsCard: tablePlusSettingsCard,
};
