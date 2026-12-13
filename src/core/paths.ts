/**
 * 路径字符串归一化：全项目唯一实现。
 *
 * Vault 内部一律用正斜杠；Windows 的 `\`、末尾多余的 `/` 各功能都曾自己处理。
 * 这里只做纯字符串转换，不涉及大小写折叠（那是各功能自己的规则，如
 * vault-switch 需要小写比较），也不折叠 `..` 段。
 */

/** 统一斜杠方向：`\` → `/` */
export function unifySlashes(path: string): string {
  return String(path ?? "").replace(/\\/g, "/");
}

/** 去掉末尾的所有斜杠（`"a//"` → `"a"`，根 `/` 会变成空串） */
export function trimTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, "");
}
