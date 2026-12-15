/**
 * 本地短 id：时间戳 36 进制 + 6 位随机后缀。
 *
 * 用于会话 id、ingest 记录 id 等只需要本机唯一、可读且不含特殊字符的标识。
 */
export function randomId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
