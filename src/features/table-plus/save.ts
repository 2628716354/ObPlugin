/**
 * 表格增强：把单表 meta 写回当前笔记。
 *
 * 关键安全约束：只替换 / 插入表格下方的注释行，绝不整文件覆盖。
 * 写回前用阅读视图渲染时的表格原文做校验，用户若已改动表格则拒绝写入。
 *
 * 所有修改走同一条串行队列，并且**在队列内部重新读取最新 meta**：
 * 连续点两次斑马纹 / 立刻改颜色时，后一次不会拿旧快照覆盖前一次。
 */
import { TFile, type App } from "obsidian";
import { errorMessage } from "../../core/errors";
import { locateTable, updateTableMeta, type SourceTable } from "./core/source";
import { pruneMetaToColumns } from "./core/meta";
import type { TableMeta } from "./core/types";

import { Notice } from "../../core/ui/notice";
let writeChain: Promise<unknown> = Promise.resolve();

export interface TableMutationResult {
  meta: TableMeta;
  /** 本次写回时重新定位到的表格快照（commentLine 等是最新的） */
  table: SourceTable;
}

function sameBody(a: SourceTable, b: SourceTable): boolean {
  return (
    a.startLine === b.startLine &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, index) => line === b.lines[index])
  );
}

/**
 * 在串行队列里修改一张表的 meta。
 * @param expected 阅读视图最近一次渲染时的表格快照，用于确认正文没被用户改过
 */
export function mutateTableMeta(
  app: App,
  file: TFile,
  expected: SourceTable,
  mutate: (meta: TableMeta) => void,
): Promise<TableMutationResult | null> {
  const task = writeChain.then(async () => {
    const source = await app.vault.read(file);
    const located = locateTable(source.split(/\r?\n/), expected.startLine);
    if (!located || !sameBody(expected, located)) {
      throw new Error("表格内容已被修改，请重新右键后再试");
    }

    const meta = pruneMetaToColumns(located.meta, located.columns);
    mutate(meta);
    const result = updateTableMeta(source, located, meta);
    await app.vault.modify(file, result.source);
    return { meta, table: { ...located, commentLine: result.commentLine, meta } };
  });

  const handled = task.catch((error) => {
    new Notice(`表格增强未保存：${errorMessage(error)}`, 6000);
    return null;
  });
  // 队列不因一次失败而中断
  writeChain = handled;
  return handled;
}
