/**
 * API 直连的 HTTP 小工具：地址拼接与错误信息提取。
 */

/**
 * 拼接 baseUrl 与接口路径。
 * 兼容两种常见填法：
 * - https://api.openai.com/v1 + /chat/completions
 * - https://api.anthropic.com + /v1/messages
 * 若 baseUrl 已以 /v1 结尾，则路径里重复的 /v1 会被去掉。
 */
export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  let suffix = path.startsWith("/") ? path : `/${path}`;
  if (base.endsWith("/v1") && suffix.startsWith("/v1/")) {
    suffix = suffix.slice(3);
  }
  return `${base}${suffix}`;
}

/** 统一提取异常文案，避免各处重复判断 Error */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 读取非 2xx 响应的错误信息，尽量解析出服务端给出的 message */
export async function readErrorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status}`;
    try {
      const payload = JSON.parse(text) as { error?: { message?: string }; message?: string };
      return payload.error?.message ?? payload.message ?? text.slice(0, 500);
    } catch {
      return text.slice(0, 500);
    }
  } catch {
    return `HTTP ${response.status}`;
  }
}
