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

/** URL 百分号解码；未编码或编码非法时原样返回（不抛错） */
export function safeDecodeUri(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 路径或文件名的扩展名（小写、不含点）；没有扩展名或以点开头时返回空串 */
export function fileExtension(path: string): string {
  const name = String(path ?? "").split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** 拆出主名与扩展名（无扩展名时 ext 为空串；`.gitignore` 这类点开头文件整体算主名） */
export function splitName(fileName: string): { base: string; ext: string } {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? { base: fileName.slice(0, dot), ext: fileName.slice(dot) } : { base: fileName, ext: "" };
}

/** 压缩包条目必须是普通相对路径：拒绝 .. / 绝对路径 / Windows 盘符与反斜杠（Zip Slip 防护） */
export function isSafeArchiveEntry(name: string): boolean {
  if (!name || name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) {
    return false;
  }
  return !name.split("/").includes("..");
}
