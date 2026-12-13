/**
 * 实时预览（编辑模式）里的表格增强。
 *
 * 不接管表格编辑：Obsidian 在光标离开表格时会把表格渲染成
 * `.cm-table-widget > .table-wrapper > table` 部件，我们只在这份已经渲染好的 DOM 上
 * 补 colgroup 列宽、颜色类与对齐；光标进入表格后 Obsidian 换回 Markdown 源码，
 * 增强自然消失 —— 输入、增删行列、拖选始终由 Obsidian 自己负责。
 *
 * 刷新时机：ViewPlugin 的 update（文档 / 视口 / 选区变化）后合并到一帧重扫；
 * 每张表按配置签名比较，配置没变就一个 DOM 属性都不动，避免和 Obsidian 的重渲染互相抖动。
 */
import type { Extension, Text } from "@codemirror/state";
import { ViewPlugin } from "@codemirror/view";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import type { FeatureHost } from "../../core/feature";
import { headerCellsOf, pickSourceTable } from "./core/match";
import { pruneMetaToColumns } from "./core/meta";
import { locateAllTables, type SourceTable } from "./core/source";
import { resolveTableView } from "./core/style";
import {
  applyTableDom,
  clearTableDom,
  globalSignature,
  tableViewSignature,
  type CellSnapshots,
} from "./dom";

/** 建一个只做视觉补强的编辑器扩展；停用（scope 释放 / 关闭开关）时撤掉已加样式 */
export function createLivePreviewExtension(host: FeatureHost): Extension {
  const snapshots: CellSnapshots = new WeakMap();

  host.scope.cleanup(() => {
    document.querySelectorAll("table.obplugin-table-plus").forEach((table) => {
      clearTableDom(table as HTMLTableElement, snapshots);
    });
  });

  class TableLivePreview {
    /** 文档版本 → 源码表格索引；只在文档变化时重建 */
    private cache: { doc: Text; tables: SourceTable[] } | null = null;
    /** 表格元素 → 最近一次套用的配置签名 */
    private readonly applied = new WeakMap<HTMLTableElement, string>();
    /**
     * Obsidian 的表格部件是**异步**渲染的（先 `.is-loading` 再补内容），
     * 插入 DOM 不一定伴随一次 CodeMirror update，所以额外盯一眼内容区的子节点变化。
     * 只监听 childList：我们自己加的是属性 / 类名，不会触发下一轮。
     */
    private readonly observer: MutationObserver;
    private frame = 0;

    constructor(private readonly view: EditorView) {
      this.observer = new MutationObserver(() => this.schedule());
      this.observer.observe(view.contentDOM, { childList: true, subtree: true });
      this.schedule();
    }

    update(update: ViewUpdate): void {
      if (host.scope.disposed) return;
      if (update.docChanged) this.cache = null;
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.geometryChanged
      ) {
        this.schedule();
      }
    }

    destroy(): void {
      this.observer.disconnect();
      if (this.frame) window.cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.clearAll();
    }

    private schedule(): void {
      if (this.frame || host.scope.disposed) return;
      this.frame = window.requestAnimationFrame(() => {
        this.frame = 0;
        this.apply();
      });
    }

    private apply(): void {
      if (host.scope.disposed) return;
      const tables = this.tables();
      if (tables.length === 0) return;

      const settings = host.settings.tablePlus;
      if (settings.enabled === false) {
        tables.forEach((table) => this.reset(table));
        return;
      }

      const sourceTables = this.sourceTables();
      if (sourceTables.length === 0) {
        tables.forEach((table) => this.reset(table));
        return;
      }

      const global = globalSignature(settings);
      for (const table of tables) {
        const sourceTable = pickSourceTable(
          sourceTables,
          headerCellsOf(table),
          this.candidateLines(table),
        );
        if (!sourceTable) {
          this.reset(table);
          continue;
        }
        const meta = pruneMetaToColumns(sourceTable.meta, sourceTable.columns);
        const signature = tableViewSignature(meta, sourceTable.columns, global);
        if (this.applied.get(table) === signature) continue;
        const view = resolveTableView(settings, meta, sourceTable.columns);
        applyTableDom(table, view, sourceTable.columns, snapshots);
        this.applied.set(table, signature);
      }
    }

    /** 已经渲染成部件的表格；类名变动时退化为内容区里所有非嵌入表格 */
    private tables(): HTMLTableElement[] {
      const root = this.view.contentDOM;
      const widgets = Array.from(root.querySelectorAll<HTMLTableElement>(".cm-table-widget table"));
      if (widgets.length > 0) return widgets;
      return Array.from(root.querySelectorAll<HTMLTableElement>("table")).filter(
        (table) => !table.closest(".markdown-embed"),
      );
    }

    private sourceTables(): SourceTable[] {
      if (!this.cache || this.cache.doc !== this.view.state.doc) {
        this.cache = {
          doc: this.view.state.doc,
          tables: locateAllTables(this.view.state.doc.toString()),
        };
      }
      return this.cache.tables;
    }

    /** 部件对应的候选行号：几何位置优先（反映表格真实所在行），DOM 位置兜底 */
    private candidateLines(table: HTMLTableElement): number[] {
      const lines: number[] = [];
      const push = (pos: number | null | undefined): void => {
        if (pos === null || pos === undefined) return;
        const line = this.view.state.doc.lineAt(pos).number - 1;
        if (!lines.includes(line)) lines.push(line);
      };
      const rect = table.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        push(this.view.posAtCoords({ x: rect.left + rect.width / 2, y: rect.top + 4 }, false));
      }
      try {
        push(this.view.posAtDOM(table, 0));
      } catch {
        // 部件不在 CodeMirror 的 DOM 视图里时忽略：已经用几何位置试过了
      }
      return lines;
    }

    /** 只清理自己改过的表格，别去动 Obsidian 自己的内联样式 */
    private reset(table: HTMLTableElement): void {
      if (!this.applied.has(table)) return;
      this.applied.delete(table);
      clearTableDom(table, snapshots);
    }

    private clearAll(): void {
      this.view.contentDOM.querySelectorAll("table").forEach((table) => {
        this.reset(table as HTMLTableElement);
      });
    }
  }

  return ViewPlugin.fromClass(TableLivePreview);
}
