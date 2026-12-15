/**
 * 数组清洗：全项目共用的字符串列表过滤与去重。
 *
 * Wiki 的命令偏好 / 探索元数据、导出链接收集与图片路径变体都只需要这两步，
 * 不再在各功能里各写一份 filter 守卫和 `Array.from(new Set(...))`。
 */

/** 只保留字符串元素；非数组返回空数组 */
export function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** 去重并去掉空串，保持首次出现的顺序 */
export function uniqueStrings(values: readonly string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}
