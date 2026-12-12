/**
 * AnyToMd 的排查日志：追加到 `%TEMP%\obplugin-anytomd.log`。
 *
 * 「AI 修复完感觉没变化」这类问题在本地没法复现：到底是模型请求失败、模型原样返回，
 * 还是写到了另一份 `(1)` 文件？日志只记**元信息**（阶段、转换器、段号、字符数、耗时、
 * 错误文案），不记正文，排查完可以直接删。
 */
import { getNodeRequire } from "../../core/node";

/** 日志文件完整路径（非桌面端返回空串） */
export function conversionLogPath(): string {
  const require = getNodeRequire();
  if (!require) return "";
  try {
    const os = require("os") as { tmpdir(): string };
    return `${os.tmpdir()}\\obplugin-anytomd.log`;
  } catch {
    return "";
  }
}

/** 追加一行 JSON 日志；任何失败都静默（日志不能影响转换本身） */
export function logConversion(stage: string, data: Record<string, unknown> = {}): void {
  const require = getNodeRequire();
  if (!require) return;
  const path = conversionLogPath();
  if (!path) return;
  try {
    const fs = require("fs") as { appendFileSync(path: string, text: string): void };
    fs.appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), stage, ...data })}\n`);
  } catch {
    /* 日志写不进去就算了 */
  }
}
