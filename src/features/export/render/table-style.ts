/**
 * 导出（PDF / EPUB）里 table-plus 的适配样式。
 *
 * 两边共用 `.obplugin-export-table.tp-*` 同名 class；除斑马纹底色与是否支持冻结首列外，
 * 结构规则必须一致，集中在这里避免改了一边忘了另一边。
 */
export function exportTableStyleCss(options: { zebraColor: string; freeze?: boolean }): string {
  const lines = [
    `.obplugin-export-table.tp-zebra tbody tr:nth-child(even) td { background-color: ${options.zebraColor}; }`,
    ".obplugin-export-table.tp-compact th, .obplugin-export-table.tp-compact td { padding: 2px 6px; }",
    ".obplugin-export-table.tp-three-line { border-top: 1.5px solid #333; border-bottom: 1.5px solid #333; }",
    ".obplugin-export-table.tp-three-line th { border: none; border-bottom: 1px solid #333; background: transparent; }",
    ".obplugin-export-table.tp-three-line td { border: none; }",
  ];
  if (options.freeze) {
    lines.push(
      ".obplugin-export-table.tp-freeze th:first-child, .obplugin-export-table.tp-freeze td:first-child { border-left: 1px solid #999; }",
    );
  }
  return lines.join("\n");
}
