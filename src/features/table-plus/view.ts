/**
 * 阅读视图里的表格增强。
 *
 * 入口是 MarkdownPostProcessor：Obsidian 已经把 GFM 表格渲染成 <table>，
 * 我们只负责加 class / colgroup / 单元格样式与交互控件。
 * 源码定位用 `ctx.getSectionInfo(tableEl)`：它给出该表格所在 section 的起始行与全文，
 * 从而找到紧跟表格的 `<!-- obplugin-table: {...} -->`。
 *
 * 所有全局监听经 `host.scope`；每张表的 DOM 清理登记在 scope.cleanup 里。
 */
import { TFile, type MarkdownPostProcessorContext } from "obsidian";
import type { FeatureHost } from "../../core/feature";
import { columnLetter, pruneMetaToColumns } from "./core/meta";
import { locateAllTables, type SourceTable } from "./core/source";
import {
  columnAlign,
  columnVAlign,
  resolveTableView,
  type TableViewModel,
} from "./core/style";
import {
  emptyTableMeta,
  H_ALIGNS,
  V_ALIGNS,
  type HAlign,
  type TableColor,
  type TableMeta,
  type VAlign,
} from "./core/types";
import { mutateTableMeta } from "./save";

const ENHANCED = "obplugin-table-plus";
const SIGNATURE = "data-tp-signature";

function isHAlign(value: string): value is HAlign {
  return (H_ALIGNS as readonly string[]).includes(value);
}

function isVAlign(value: string): value is VAlign {
  return (V_ALIGNS as readonly string[]).includes(value);
}

function alignLabel(value: HAlign): string {
  return value === "left" ? "左" : value === "center" ? "中" : "右";
}

function valignLabel(value: VAlign): string {
  return value === "top" ? "上" : value === "middle" ? "中" : "下";
}

/** 语义色 → 阅读视图 CSS 类（具体色值在 styles.css 用主题变量定义） */
function colorClass(kind: "bg" | "fg", color: TableColor): string {
  return `tp-${kind}-${color}`;
}

function signatureOf(meta: TableMeta, columns: number, globalVersion: string): string {
  return `${globalVersion}|${columns}|${JSON.stringify(meta)}`;
}

export class TableEnhancer {
  /** 表格 → 最近一次应用的配置签名，避免 Obsidian 频繁重渲染时重复操作 */
  private readonly applied = new WeakMap<HTMLTableElement, string>();
  /** 表格 → 最近一次源码定位快照（写回时校验正文；WeakMap 随 DOM 一起回收） */
  private readonly sources = new WeakMap<HTMLTableElement, { file: TFile; table: SourceTable }>();
  /** 单元格被插件改写前的内联样式，停用 / 关闭时原样还原（不能误删 Obsidian 的 GFM 对齐） */
  private readonly originalStyles = new WeakMap<
    HTMLTableCellElement,
    { textAlign: string; verticalAlign: string; cellBg: string }
  >();

  constructor(private readonly host: FeatureHost) {
    this.installGlobalEvents();
  }

  /** post processor 回调 */
  process = async (el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> => {
    const tablesIn = (): HTMLTableElement[] => {
      const list = Array.from(el.querySelectorAll("table")) as HTMLTableElement[];
      if (el instanceof HTMLTableElement) list.unshift(el);
      return list;
    };
    if (this.host.scope.disposed) return;
    if (this.host.settings.tablePlus?.enabled === false) {
      tablesIn().forEach((table) => this.restore(table));
      return;
    }
    // 必须用 ctx.sourcePath：悬浮预览 / 分屏里被渲染的笔记未必是 workspace 的 activeFile
    const file = this.host.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) return;

    // 直接读全文：section.text 只覆盖当前 section，表格下方的注释可能被划到下一段。
    // cachedRead 走 Obsidian 的缓存，不会产生磁盘 IO 风暴。
    const source = await this.host.app.vault.cachedRead(file);
    if (this.host.scope.disposed) return;
    const sourceTables = locateAllTables(source);

    const tables = Array.from(el.querySelectorAll("table"));
    if (el.matches("table")) tables.unshift(el as HTMLTableElement);
    tables.forEach((table) => {
      const section = ctx.getSectionInfo(table);
      const hint = section?.lineStart ?? -1;
      const sourceTable = this.pickSourceTable(sourceTables, table, hint);
      if (sourceTable) this.enhance(table, sourceTable, file.path);
    });
  };

  /**
   * 在全文表格里挑出当前 DOM 表：先用 section 起始行就近匹配，
   * 行号不可用时退化为表头文本匹配（去掉 Markdown 标记后比较）。
   */
  private pickSourceTable(
    tables: readonly SourceTable[],
    table: HTMLTableElement,
    hint: number,
  ): SourceTable | null {
    if (tables.length === 0) return null;
    if (hint >= 0) {
      let best: SourceTable | null = null;
      let distance = Number.POSITIVE_INFINITY;
      for (const candidate of tables) {
        const d = Math.abs(candidate.startLine - hint);
        if (d < distance) {
          best = candidate;
          distance = d;
        }
      }
      // section 起点离表头通常不超过几行（引用 / 列表前缀）；太远说明对应关系不可靠
      if (best && distance <= 8) return best;
    }
    const headerCells = Array.from(table.rows[0]?.cells ?? []).map((cell) =>
      (cell.textContent ?? "").replace(/\s+/g, ""),
    );
    let fallback: SourceTable | null = null;
    for (const candidate of tables) {
      const sourceCells = (candidate.lines[0] ?? "")
        .replace(/^[^|]*\|/, "")
        .split("|")
        .map((cell) => cell.replace(/[*_`~[\]()]/g, "").replace(/\s+/g, ""));
      if (sourceCells.length !== headerCells.length) continue;
      if (sourceCells.every((cell, index) => cell.includes(headerCells[index] ?? ""))) {
        fallback = candidate;
        break;
      }
    }
    return fallback;
  }

  private globalVersion(): string {
    const settings = this.host.settings.tablePlus;
    return [
      settings.enabled,
      settings.zebra,
      settings.compact,
      settings.threeLine,
      settings.stickyHeader,
      settings.freezeFirstColumn,
    ].join("/");
  }

  private enhance(table: HTMLTableElement, sourceTable: SourceTable, filePath: string): void {
    const meta = pruneMetaToColumns(sourceTable.meta, sourceTable.columns);
    // 行号可能因上方插入内容而变化，即使配置没变也要刷新定位信息
    table.dataset.tpHeader = String(sourceTable.startLine);
    table.dataset.tpFile = filePath;
    this.sources.set(table, {
      file: this.host.app.vault.getAbstractFileByPath(filePath) as TFile,
      table: sourceTable,
    });

    const global_ = this.host.settings.tablePlus;
    const view = resolveTableView(global_, meta, sourceTable.columns);
    const signature = signatureOf(meta, sourceTable.columns, this.globalVersion());
    if (table.getAttribute(SIGNATURE) === signature && this.applied.get(table) === signature) {
      return;
    }

    this.applyView(table, view, sourceTable.columns);
    this.attachControls(table);
    this.applied.set(table, signature);
    table.setAttribute(SIGNATURE, signature);
  }

  private applyView(table: HTMLTableElement, view: TableViewModel, columns: number): void {
    table.classList.add(ENHANCED);
    table.classList.toggle("tp-zebra", view.zebra);
    table.classList.toggle("tp-compact", view.compact);
    table.classList.toggle("tp-three-line", view.threeLine);
    table.classList.toggle("tp-sticky", view.sticky);
    table.classList.toggle("tp-freeze", view.freeze);

    // 列宽：<colgroup> 比给每个 td 设 width 更稳定；只复用自己创建的 colgroup，
    // 绝不接管主题 / 其他插件已有的 colgroup。
    let colgroup = table.querySelector<HTMLTableColElement>("colgroup[data-tp-colgroup]");
    if (!colgroup) {
      colgroup = document.createElement("colgroup");
      colgroup.dataset.tpColgroup = "1";
      table.prepend(colgroup);
    }
    colgroup.replaceChildren();
    for (let column = 0; column < columns; column += 1) {
      const col = document.createElement("col");
      const width = view.widths[column];
      if (width) col.style.width = `${width}px`;
      col.dataset.tpColumn = columnLetter(column);
      colgroup.append(col);
    }

    const rows = Array.from(table.rows);
    rows.forEach((row, rowIndex) => {
      Array.from(row.cells).forEach((cell, columnIndex) => {
        if (!this.originalStyles.has(cell)) {
          this.originalStyles.set(cell, {
            textAlign: cell.style.textAlign,
            verticalAlign: cell.style.verticalAlign,
            cellBg: cell.style.getPropertyValue("--tp-cell-bg"),
          });
        }
        // 清掉上一轮的颜色类，避免主题/配置更新后残留
        for (const className of Array.from(cell.classList)) {
          if (className.startsWith("tp-bg-") || className.startsWith("tp-fg-")) {
            cell.classList.remove(className);
          }
        }
        const address = `${columnLetter(columnIndex)}${rowIndex + 1}`;
        const bg = view.bg[address];
        const fg = view.fg[address];
        if (bg) {
          cell.classList.add(colorClass("bg", bg));
          // sticky 表头 / 首列需要不透明背景；颜色类同时提供 --tp-cell-bg
          cell.style.setProperty("--tp-cell-bg", `var(--tp-bg-${bg})`);
        } else {
          cell.style.removeProperty("--tp-cell-bg");
        }
        if (fg) cell.classList.add(colorClass("fg", fg));

        const align = columnAlign(view, columnIndex);
        const original = this.originalStyles.get(cell);
        if (align) cell.style.textAlign = align;
        else cell.style.textAlign = original?.textAlign ?? "";
        const va = columnVAlign(view, columnIndex);
        if (va) cell.style.verticalAlign = va;
        else cell.style.verticalAlign = original?.verticalAlign ?? "";
      });
    });
  }

  /** 表头拖宽手柄 + 悬浮工具条（事件委托在 document 上，这里只插 DOM） */
  private attachControls(table: HTMLTableElement): void {
    // 工具条不能作为 <table> 的直接子元素（非法表格内容，浏览器可能 foster-parent）。
    // Obsidian 阅读视图通常已有 .table-wrapper；没有就补一个仅用于定位的容器。
    let host: HTMLElement;
    if (table.parentElement?.classList.contains("table-wrapper")) {
      host = table.parentElement;
    } else if (table.parentElement?.classList.contains("tp-host")) {
      host = table.parentElement;
    } else {
      host = document.createElement("div");
      host.className = "tp-host";
      table.before(host);
      host.append(table);
    }
    host.classList.add("tp-host");
    if (host.querySelector(":scope > .tp-toolbar")) return;

    if (!document.body.classList.contains("is-mobile")) {
      const headerRow = table.tHead?.rows[0] ?? table.rows[0];
      if (headerRow) {
        Array.from(headerRow.cells).forEach((cell, index) => {
          if (cell.querySelector(".tp-resize")) return;
          const handle = document.createElement("span");
          handle.className = "tp-resize";
          handle.dataset.tpColumn = String(index);
          handle.title = "拖动调整列宽，双击恢复自动";
          handle.setAttribute("aria-hidden", "true");
          cell.append(handle);
        });
      }
    }

    const toolbar = document.createElement("div");
    toolbar.className = "tp-toolbar";
    toolbar.contentEditable = "false";
    toolbar.innerHTML = `
      <button type="button" data-tp-action="zebra" title="斑马纹">斑</button>
      <button type="button" data-tp-action="three-line" title="三线表">线</button>
      <button type="button" data-tp-action="compact" title="紧凑行高">紧</button>
      <button type="button" data-tp-action="sticky" title="粘性表头">吸</button>
      <button type="button" data-tp-action="freeze" title="冻结首列">冻</button>
      <button type="button" data-tp-action="reset" title="清除本表增强">×</button>
    `;
    host.append(toolbar);
  }

  /* ---------------------------------------------------------- 交互 */

  private installGlobalEvents(): void {
    const scope = this.host.scope;
    scope.onDom(document, "pointerdown", (event: PointerEvent) => this.onPointerDown(event), true);
    scope.onDom(document, "dblclick", (event: MouseEvent) => this.onDoubleClick(event), true);
    scope.onDom(document, "contextmenu", (event: MouseEvent) => this.onContextMenu(event));
    scope.onDom(document, "click", (event: MouseEvent) => this.onClick(event));
    scope.cleanup(() => {
      document.querySelectorAll("table.obplugin-table-plus").forEach((table) => {
        this.restore(table as HTMLTableElement);
      });
    });
  }

  /** 去掉插件加到某张表上的一切，恢复 Obsidian 原生外观（停用功能 / 关闭总开关时调用） */
  private restore(table: HTMLTableElement): void {
    table.classList.remove(ENHANCED, "tp-zebra", "tp-compact", "tp-three-line", "tp-sticky", "tp-freeze");
    table.removeAttribute(SIGNATURE);
    table.removeAttribute("data-tp-header");
    table.removeAttribute("data-tp-file");
    table.querySelectorAll(".tp-toolbar,.tp-resize").forEach((node) => node.remove());
    table.parentElement
      ?.querySelectorAll(":scope > .tp-toolbar")
      .forEach((node) => node.remove());
    table.querySelectorAll("colgroup[data-tp-colgroup]").forEach((node) => node.remove());
    Array.from(table.rows).forEach((row) => {
      Array.from(row.cells).forEach((cell) => {
        for (const className of Array.from(cell.classList)) {
          if (className.startsWith("tp-bg-") || className.startsWith("tp-fg-")) {
            cell.classList.remove(className);
          }
        }
        const original = this.originalStyles.get(cell);
        if (original) {
          cell.style.textAlign = original.textAlign;
          cell.style.verticalAlign = original.verticalAlign;
          if (original.cellBg) cell.style.setProperty("--tp-cell-bg", original.cellBg);
          else cell.style.removeProperty("--tp-cell-bg");
        }
      });
    });
    const host = table.parentElement;
    if (host?.classList.contains("tp-host")) {
      host.classList.remove("tp-host");
      if (!host.classList.contains("table-wrapper")) {
        host.before(table);
        host.remove();
      }
    }
  }

  private tableFromEvent(target: EventTarget | null): HTMLTableElement | null {
    if (!(target instanceof Element)) return null;
    const direct = target.closest("table.obplugin-table-plus");
    if (direct) return direct as HTMLTableElement;
    // 工具条挂在 table 的外层容器上，不在 table 内部
    const host = target.closest(".tp-host");
    return host?.querySelector("table.obplugin-table-plus") ?? null;
  }

  /** 取最近一次渲染时的源码快照；没有快照（例如外部静态渲染）时放弃写回 */
  private sourceFor(table: HTMLTableElement): { file: TFile; table: SourceTable } | null {
    const source = this.sources.get(table);
    if (!source) return null;
    if (this.host.app.vault.getAbstractFileByPath(source.file.path) !== source.file) return null;
    return source;
  }

  private onPointerDown(event: PointerEvent): void {
    const handle = event.target instanceof Element ? event.target.closest(".tp-resize") : null;
    if (!handle) return;
    const table = this.tableFromEvent(handle);
    if (!table) return;
    event.preventDefault();
    event.stopPropagation();

    const column = Number((handle as HTMLElement).dataset.tpColumn ?? "0");
    const startX = event.clientX;
    const startWidth = (handle.parentElement as HTMLElement).getBoundingClientRect().width;
    const col = table.querySelectorAll("colgroup[data-tp-colgroup] col")[column] as
      | HTMLTableColElement
      | undefined;
    let width = startWidth;
    let moved = false;

    const move = (moveEvent: PointerEvent): void => {
      const delta = moveEvent.clientX - startX;
      if (Math.abs(delta) > 2) moved = true;
      if (!moved) return;
      width = Math.max(48, Math.round(startWidth + delta));
      if (col) col.style.width = `${width}px`;
    };
    const finish = (persistWidth: boolean): void => {
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", cancel, true);
      document.body.classList.remove("tp-resizing");
      if (!persistWidth || !moved) return;
      void this.persist(table, (meta) => {
        const next = [...meta.w];
        while (next.length <= column) next.push(null);
        next[column] = width;
        meta.w = next;
      });
    };
    const up = (): void => finish(true);
    const cancel = (): void => finish(false);
    document.body.classList.add("tp-resizing");
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", cancel, true);
  }

  /** 双击表头手柄：该列恢复自动宽度 */
  private onDoubleClick(event: MouseEvent): void {
    const handle = event.target instanceof Element ? event.target.closest(".tp-resize") : null;
    if (!handle) return;
    const table = this.tableFromEvent(handle);
    if (!table) return;
    event.preventDefault();
    event.stopPropagation();
    const column = Number((handle as HTMLElement).dataset.tpColumn ?? "0");
    void this.persist(table, (meta) => {
      if (column < meta.w.length) meta.w[column] = null;
    });
  }

  private onContextMenu(event: MouseEvent): void {
    const cell = event.target instanceof Element ? event.target.closest("td,th") : null;
    const table = this.tableFromEvent(event.target);
    if (!cell || !table) return;
    // 不抢占链接 / 代码块自身的右键
    if (event.target instanceof Element && event.target.closest("a,code,pre")) return;
    event.preventDefault();
    event.stopPropagation();
    void this.openCellMenu(event, table, cell as HTMLTableCellElement);
  }

  private openCellMenu(event: MouseEvent, table: HTMLTableElement, cell: HTMLTableCellElement): void {
    if (!this.sourceFor(table)) return;
    const row = (cell.parentElement as HTMLTableRowElement | null)?.rowIndex ?? 0;
    const column = cell.cellIndex;

    const menu = document.createElement("div");
    menu.className = "tp-menu";
    menu.style.left = `${event.clientX}px`;
    menu.style.top = `${event.clientY}px`;
    menu.innerHTML = `
      <div class="tp-menu-title">单元格 ${columnLetter(column)}${row + 1}</div>
      <div class="tp-menu-row"><span>底色</span>${this.colorSwatches("bg")}</div>
      <div class="tp-menu-row"><span>文字</span>${this.colorSwatches("fg")}</div>
      <div class="tp-menu-row"><span>水平</span>
        ${H_ALIGNS.map((align) => `<button type="button" data-tp-align="${align}">${alignLabel(align)}</button>`).join("")}
      </div>
      <div class="tp-menu-row"><span>垂直</span>
        ${V_ALIGNS.map((valign) => `<button type="button" data-tp-valign="${valign}">${valignLabel(valign)}</button>`).join("")}
      </div>
      <div class="tp-menu-row"><button type="button" data-tp-action="clear-cell">清除本格颜色</button></div>
    `;
    document.body.append(menu);
    const close = (): void => menu.remove();
    const onAway = (away: MouseEvent): void => {
      if (!menu.contains(away.target as Node)) {
        close();
        document.removeEventListener("pointerdown", onAway, true);
      }
    };
    // 延迟一帧，避免触发本次 contextmenu 的同一次按下立刻把它关掉
    window.setTimeout(() => document.addEventListener("pointerdown", onAway, true), 0);
    this.host.scope.cleanup(() => {
      close();
      document.removeEventListener("pointerdown", onAway, true);
    });

    menu.addEventListener("click", (clickEvent) => {
      const button = clickEvent.target instanceof Element ? clickEvent.target.closest("button") : null;
      if (!button) return;
      const action = button.getAttribute("data-tp-color-kind");
      const color = button.getAttribute("data-tp-color") as TableColor | null;
      const align = button.getAttribute("data-tp-align");
      const valign = button.getAttribute("data-tp-valign");
      void this.persist(table, (meta) => {
        const address = `${columnLetter(column)}${row + 1}`;
        if (action && color) {
          const map = action === "bg" ? meta.bg : meta.fg;
          if (map[address] === color) delete map[address];
          else map[address] = color;
        }
        if (align && isHAlign(align)) meta.align[columnLetter(column)] = align;
        if (valign && isVAlign(valign)) meta.va[columnLetter(column)] = valign;
        if (button.getAttribute("data-tp-action") === "clear-cell") {
          delete meta.bg[address];
          delete meta.fg[address];
        }
      });
      close();
    });
  }

  private colorSwatches(kind: "bg" | "fg"): string {
    const colors: TableColor[] = ["gray", "red", "orange", "yellow", "green", "blue", "purple"];
    return colors
      .map(
        (color) =>
          `<button type="button" class="tp-swatch tp-bg-${color}" data-tp-color-kind="${kind}" data-tp-color="${color}" title="${color}"></button>`,
      )
      .join("");
  }

  private onClick(event: MouseEvent): void {
    const button = event.target instanceof Element ? event.target.closest("[data-tp-action]") : null;
    const table = this.tableFromEvent(event.target);
    if (!button || !table) return;
    const action = button.getAttribute("data-tp-action") ?? "";
    event.preventDefault();
    event.stopPropagation();

    if (action === "reset") {
      void this.persist(table, (meta) => {
        const fresh = emptyTableMeta();
        meta.w = fresh.w;
        meta.bg = fresh.bg;
        meta.fg = fresh.fg;
        meta.align = fresh.align;
        meta.va = fresh.va;
        meta.style = undefined;
        meta.zebra = undefined;
        meta.compact = undefined;
        meta.sticky = undefined;
        meta.freeze = undefined;
      });
      return;
    }

    void this.persist(table, (meta) => {
      const flip = (value: 0 | 1 | undefined, fallback: boolean): 0 | 1 =>
        value === undefined ? (fallback ? 0 : 1) : value === 1 ? 0 : 1;
      const settings = this.host.settings.tablePlus;
      if (action === "zebra") meta.zebra = flip(meta.zebra, settings.zebra);
      if (action === "compact") meta.compact = flip(meta.compact, settings.compact);
      if (action === "sticky") meta.sticky = flip(meta.sticky, settings.stickyHeader);
      if (action === "freeze") meta.freeze = flip(meta.freeze, settings.freezeFirstColumn);
      if (action === "three-line") {
        const current = meta.style === "three-line" || (!meta.style && settings.threeLine);
        meta.style = current ? "default" : "three-line";
      }
    });
  }

  /** 修改 meta → 串行写回 → 立即重绘当前表（不等 Obsidian 重新渲染） */
  private async persist(table: HTMLTableElement, mutate: (meta: TableMeta) => void): Promise<void> {
    const source = this.sourceFor(table);
    if (!source) return;
    const result = await mutateTableMeta(this.host.app, source.file, source.table, mutate);
    if (!result) return;

    // 连续操作时行号不变（只增删表格下方的注释行），但 commentLine 要保持最新
    source.table = result.table;
    const view = resolveTableView(this.host.settings.tablePlus, result.meta, result.table.columns);
    this.applyView(table, view, result.table.columns);
    this.applied.set(table, signatureOf(result.meta, result.table.columns, this.globalVersion()));
    table.setAttribute(SIGNATURE, this.applied.get(table) ?? "");
  }
}
