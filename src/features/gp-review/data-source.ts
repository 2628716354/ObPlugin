/**
 * GP复盘数据源表格解析（纯逻辑，不依赖 obsidian / DOM）。
 *
 * 数据源是一张 Markdown 表格（表头含「左列 | 类型」，可加「ID」与「宽度」列）：
 * - ID 列可选，作为字段唯一标识；改了「左列」展示别名时，目标文件里该列按 ID 原地改名，
 *   不会新旧别名各留一列；没有 ID 列时以展示名作为标识（向后兼容）；
 * - 左列非空 = 定义一个字段；类型填「枚举」或「文本」；宽度填百分比（如 100% / 50%），
 *   留空则文本默认 100、枚举默认 50（完全不写「宽度」列时沿用旧的自适应布局）；
 * - 枚举字段下面「左列留空」的每一行，除 ID 列与「宽度」百分比外的非空单元格都是选项
 *   （兼容 `| | 红 |`、`| | | 红 |`、`| | 红 | |` 与带 ID 列的 `| | | 红 | |` 写法）。
 */
import { isSeparatorRow, splitTableCells } from "./markdown-table";
import type { GpDataSource, GpField } from "./types";

/** 解析「宽度」列：空白 → undefined；非空必须是 1–100 的百分比数字 */
function parseGpFieldWidth(raw: string, label: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*(%?)$/.exec(trimmed);
  if (!match) {
    throw new Error(`数据源字段「${label}」的宽度应填百分比（如 100% / 50%）`);
  }
  const width = Number(match[1]);
  if (!Number.isFinite(width) || width <= 0 || width > 100) {
    throw new Error(`数据源字段「${label}」的宽度需在 1%–100% 之间`);
  }
  return Math.round(width * 100) / 100;
}

/**
 * 字段在录入区占的百分比宽度（1–100，供 100 列网格 `gridColumn: span N` 使用）：
 * 显式「宽度」优先，否则文本默认整行、枚举默认半行。
 */
export function resolveGpFieldSpan(field: Pick<GpField, "type" | "width">): number {
  const raw = field.width ?? (field.type === "text" ? 100 : 50);
  return Math.min(100, Math.max(1, Math.round(raw)));
}

/** 解析数据源表格；表头 / 分隔行 / 枚举选项缺失或 ID 重复时给出明确报错 */
export function parseGpDataSource(content: string): GpDataSource {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const title = heading ? heading.replace(/^#{1,6}\s+/, "").trim() : "GP复盘数据源";

  let headerIndex = -1;
  let leftIndex = -1;
  let typeIndex = -1;
  /** 「ID」列下标（可选；-1 表示没有该列） */
  let idIndex = -1;
  /** 「宽度」列下标（可选；-1 表示没有该列） */
  let widthColumnIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const cells = splitTableCells(lines[i]);
    if (cells.length < 2) continue;
    const names = cells.map((cell) => cell.replace(/\s/g, "").toLowerCase());
    const left = names.indexOf("左列");
    const type = names.indexOf("类型");
    if (left < 0 || type < 0 || left === type) continue;
    headerIndex = i;
    leftIndex = left;
    typeIndex = type;
    idIndex = names.findIndex((name, index) => name === "id" && index !== left && index !== type);
    widthColumnIndex = names.findIndex(
      (name, index) =>
        index > Math.max(left, type) && (name === "宽度" || name === "width"),
    );
    break;
  }
  if (headerIndex < 0) {
    throw new Error("数据源里找不到表头含「左列 | 类型」的 Markdown 表格");
  }
  const separatorIndex = headerIndex + 1;
  if (separatorIndex >= lines.length || !isSeparatorRow(splitTableCells(lines[separatorIndex]))) {
    throw new Error("数据源表格缺少分隔行（表头下一行应为 | --- | --- |）");
  }

  const fields: GpField[] = [];
  const seenIds = new Set<string>();
  for (let i = separatorIndex + 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) {
      if (fields.length > 0) break;
      continue;
    }
    const cells = splitTableCells(line);
    if (isSeparatorRow(cells)) continue;
    const left = cells[leftIndex] ?? "";
    const type = cells[typeIndex] ?? "";
    if (left) {
      const id = idIndex >= 0 ? (cells[idIndex] ?? "").trim() : "";
      if (id) {
        if (seenIds.has(id)) throw new Error(`数据源字段 ID「${id}」重复，ID 必须唯一`);
        seenIds.add(id);
      }
      const isEnum = type === "枚举" || type.toLowerCase() === "enum";
      const width = parseGpFieldWidth(
        widthColumnIndex >= 0 ? (cells[widthColumnIndex] ?? "") : "",
        left,
      );
      fields.push({
        ...(id ? { id } : {}),
        label: left,
        type: isEnum ? "enum" : "text",
        options: [],
        ...(width !== undefined ? { width } : {}),
      });
    } else {
      const current = fields[fields.length - 1];
      // 选项行：跳过 ID / 左列 / 宽度百分比单元格，其余非空单元格都是选项
      const options = cells.filter((cell, columnIndex) => {
        if (cell === "") return false;
        if (columnIndex === idIndex || columnIndex === leftIndex) return false;
        if (
          columnIndex === widthColumnIndex &&
          /^\d+(?:\.\d+)?\s*%?$/.test(cell.trim())
        ) {
          return false;
        }
        return true;
      });
      if (current && current.type === "enum") {
        for (const option of options) {
          if (!current.options.includes(option)) current.options.push(option);
        }
      }
    }
  }
  if (fields.length === 0) throw new Error("数据源表格没有解析出任何字段");
  for (const field of fields) {
    if (field.type === "enum" && field.options.length === 0) {
      throw new Error(
        `数据源字段「${field.label}」标为枚举，但下面没有列出选项（左列留空、后续列填选项）`,
      );
    }
  }
  return { title, fields };
}
