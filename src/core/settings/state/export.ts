/**
 * 导出功能卡片：默认导出目录与同名文件处理方式。
 * PDF 排版参数不在这里 —— 它们随「导出 PDF」弹窗一起出现，改一次即写回设置。
 */

import type { ConflictMode } from "../config";
import type { SettingsContext } from "./types";

import { Notice } from "../../ui/notice";
export interface ExportState {
  /** 默认导出目录（输入框绑定） */
  exportFolder: string;
  /** 导出文件名模板（输入框绑定，空 = 笔记名） */
  exportFileNameTemplate: string;
  /** 同名文件处理方式（下拉框绑定） */
  conflictMode: ConflictMode;
  /** 自定义下拉菜单是否展开 */
  conflictOpen: boolean;
  persistFolder(): Promise<void>;
  persistFileNameTemplate(): Promise<void>;
  toggleConflictMenu(): void;
  closeConflictMenu(): void;
  chooseConflict(mode: string): Promise<void>;
}

export function createExportState(ctx: SettingsContext): ExportState {
  const plugin = ctx.plugin;

  return {
    exportFolder: plugin.settings.exportModule.folder,
    exportFileNameTemplate: plugin.settings.exportModule.fileNameTemplate,
    conflictMode: plugin.settings.exportModule.conflictMode,
    conflictOpen: false,

    async persistFolder(this: ExportState): Promise<void> {
      const value = this.exportFolder.trim().replace(/^\/+|\/+$/g, "");
      this.exportFolder = value;
      plugin.settings.exportModule.folder = value;
      await plugin.saveSettings();
      new Notice(value ? `默认导出目录：${value}` : "已改为每次询问导出位置", 3000);
    },

    async persistFileNameTemplate(this: ExportState): Promise<void> {
      const value = this.exportFileNameTemplate.trim();
      this.exportFileNameTemplate = value;
      plugin.settings.exportModule.fileNameTemplate = value;
      await plugin.saveSettings();
      new Notice(value ? `导出文件名模板：${value}` : "已改为使用笔记名作为文件名", 3000);
    },

    toggleConflictMenu(this: ExportState): void {
      this.conflictOpen = !this.conflictOpen;
    },

    closeConflictMenu(this: ExportState): void {
      this.conflictOpen = false;
    },

    async chooseConflict(this: ExportState, mode: string): Promise<void> {
      this.conflictOpen = false;
      const next: ConflictMode = mode === "rename" ? "rename" : "overwrite";
      if (next === this.conflictMode) return;
      this.conflictMode = next;
      plugin.settings.exportModule.conflictMode = next;
      await plugin.saveSettings();
      new Notice(next === "overwrite" ? "同名文件将直接覆盖" : "同名文件将自动加序号", 3000);
    },
  };
}
