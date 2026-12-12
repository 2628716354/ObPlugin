/**
 * 导出功能卡片：默认目录、同名文件处理与 PDF 排版参数。
 */
import { Notice } from "obsidian";
import type { ConflictMode } from "../config";
import {
  DEFAULT_PDF_SETTINGS,
  normalizePdfSettings,
  type PdfPageSize,
} from "../../../features/export/pdf/options";
import type { SettingsContext } from "./types";

export interface ExportState {
  /** 默认导出目录（输入框绑定） */
  exportFolder: string;
  /** 同名文件处理方式（下拉框绑定） */
  conflictMode: ConflictMode;
  /** 自定义下拉菜单是否展开 */
  conflictOpen: boolean;
  /** PDF 页面尺寸（下拉框） */
  pdfPageSize: PdfPageSize;
  /** PDF 页面尺寸下拉菜单是否展开 */
  pdfPageSizeOpen: boolean;
  /** PDF 页边距（毫米） */
  pdfMargin: number;
  /** 是否打印背景色 / 背景图 */
  pdfPrintBackground: boolean;
  /** 页眉模板 */
  pdfHeader: string;
  /** 页脚模板 */
  pdfFooter: string;
  persistFolder(): Promise<void>;
  toggleConflictMenu(): void;
  closeConflictMenu(): void;
  chooseConflict(mode: string): Promise<void>;
  togglePageSizeMenu(): void;
  closePageSizeMenu(): void;
  choosePageSize(size: string): Promise<void>;
  persistPdf(): Promise<void>;
  resetPdf(): Promise<void>;
}

export function createExportState(ctx: SettingsContext): ExportState {
  const plugin = ctx.plugin;
  const pdf = plugin.settings.exportModule.pdf;

  return {
    exportFolder: plugin.settings.exportModule.folder,
    conflictMode: plugin.settings.exportModule.conflictMode,
    conflictOpen: false,
    pdfPageSize: pdf.pageSize,
    pdfPageSizeOpen: false,
    pdfMargin: pdf.margin,
    pdfPrintBackground: pdf.printBackground,
    pdfHeader: pdf.header,
    pdfFooter: pdf.footer,

    async persistFolder(this: ExportState): Promise<void> {
      const value = this.exportFolder.trim().replace(/^\/+|\/+$/g, "");
      this.exportFolder = value;
      plugin.settings.exportModule.folder = value;
      await plugin.saveSettings();
      new Notice(value ? `默认导出目录：${value}` : "已改为每次询问导出位置", 3000);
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

    togglePageSizeMenu(this: ExportState): void {
      this.pdfPageSizeOpen = !this.pdfPageSizeOpen;
    },

    closePageSizeMenu(this: ExportState): void {
      this.pdfPageSizeOpen = false;
    },

    async choosePageSize(this: ExportState, size: string): Promise<void> {
      this.pdfPageSizeOpen = false;
      this.pdfPageSize = size as PdfPageSize;
      await this.persistPdf();
      new Notice(`PDF 页面尺寸：${this.pdfPageSize}`, 3000);
    },

    /** 把卡片上四个 PDF 字段一起规整后落盘（夹紧越界页边距、同步回输入框） */
    async persistPdf(this: ExportState): Promise<void> {
      const next = normalizePdfSettings({
        pageSize: this.pdfPageSize,
        margin: this.pdfMargin,
        printBackground: this.pdfPrintBackground,
        header: this.pdfHeader,
        footer: this.pdfFooter,
      });
      Object.assign(plugin.settings.exportModule.pdf, next);
      this.pdfPageSize = next.pageSize;
      this.pdfMargin = next.margin;
      this.pdfPrintBackground = next.printBackground;
      this.pdfHeader = next.header;
      this.pdfFooter = next.footer;
      await plugin.saveSettings();
    },

    async resetPdf(this: ExportState): Promise<void> {
      Object.assign(plugin.settings.exportModule.pdf, DEFAULT_PDF_SETTINGS);
      this.pdfPageSize = DEFAULT_PDF_SETTINGS.pageSize;
      this.pdfMargin = DEFAULT_PDF_SETTINGS.margin;
      this.pdfPrintBackground = DEFAULT_PDF_SETTINGS.printBackground;
      this.pdfHeader = DEFAULT_PDF_SETTINGS.header;
      this.pdfFooter = DEFAULT_PDF_SETTINGS.footer;
      await plugin.saveSettings();
      new Notice("已恢复 PDF 默认排版参数", 3000);
    },
  };
}
