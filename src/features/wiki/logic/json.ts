/**
 * 模型 JSON 输出的宽容解析：统一剥掉 ```json 围栏 / 前后解释文字，并截取原文片段用于报错。
 *
 * Wiki 的 ingest 与 lint 都要求模型只返回 JSON，但实际常带代码围栏或一句开场白；
 * 两个入口共用同一套剥离规则，避免一边能解析、另一边却报格式错误。
 */

/** 去掉 ```json ... ``` 包裹，兼容模型喜欢加解释文字的情况 */
export function stripCodeFence(raw: string): string {
  const text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) return text.slice(start, end + 1);
  return text;
}

/** 把 AI 原始输出压成可读片段，便于用户定位失败原因 */
export function excerpt(raw: string, limit = 600): string {
  const text = raw.trim();
  if (!text) return "（空）";
  return text.length > limit ? `${text.slice(0, limit)}\n…（共 ${text.length} 字，已截断）` : text;
}
