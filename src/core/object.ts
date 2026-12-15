/**
 * 普通对象守卫：全项目唯一的「非 null、非数组的对象」判断。
 *
 * 设置迁移、PDF 参数 / 元数据、表格配置解析、会话快照与 Wiki 解析都曾各写一份
 * `value !== null && typeof value === "object" && !Array.isArray(value)`。
 * 需要类型守卫用 isRecord，需要安全取值用 asRecord（非法值回退空对象）。
 */
export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}
