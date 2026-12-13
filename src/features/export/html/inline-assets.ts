/**
 * 【HTML 导出：资源内联】
 *
 * 单文件 HTML 要求所有图片 / 字体都在文件内部。渲染出的正文里除了 Markdown 图片语法，
 * 还可能有手写 HTML 的 `<img src>`、`poster`、`<style>` 里的 `url(...)`，
 * 所以这里对最终 HTML 再扫一遍，把本地资源交给读取回调换成 data URI。
 *
 * 外部链接（http/https/协议相对）、锚点、已经是 data:/blob: 的一律跳过。
 */

export interface InlineAssetResult {
  html: string;
  /** 未能读取的本地资源（去重后） */
  missing: string[];
  /** 成功内联的次数 */
  inlined: number;
}

/** 本地资源 URL 归一化；不属于本地资源时返回 null */
export function normalizeAssetUrl(raw: string): string | null {
  const trimmed = String(raw ?? "")
    .trim()
    .replace(/^<|>$/g, "");
  if (!trimmed) return null;
  if (/^(data:|blob:|https?:|\/\/|#|mailto:|tel:|javascript:)/i.test(trimmed)) return null;
  const cleaned = trimmed
    .replace(/^\.\//, "")
    .split("#")[0]
    .split("?")[0];
  if (!cleaned) return null;
  try {
    return decodeURIComponent(cleaned);
  } catch {
    return cleaned;
  }
}

/** 字节 → base64（桌面端优先 Buffer，移动端退化为分块 btoa） */
export function bytesToBase64(bytes: Uint8Array): string {
  const buffer = (globalThis as { Buffer?: { from(value: Uint8Array): { toString(encoding: string): string } } })
    .Buffer;
  if (buffer) return buffer.from(bytes).toString("base64");

  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

const ATTRIBUTE_RE = /\b(src|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
const STYLE_ATTR_RE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/**
 * 扫描并内联 HTML 里的本地资源。
 * `read` 返回 data URI；返回 null 表示读不到（记入 missing，原地址保留）。
 */
export async function inlineHtmlAssets(
  html: string,
  read: (url: string) => Promise<string | null>,
): Promise<InlineAssetResult> {
  const cache = new Map<string, string | null>();
  const missing = new Set<string>();
  let inlined = 0;

  const resolve = async (rawUrl: string): Promise<string | null> => {
    const url = normalizeAssetUrl(rawUrl);
    if (!url) return null;
    if (cache.has(url)) return cache.get(url) ?? null;
    const data = await read(url).catch(() => null);
    cache.set(url, data);
    if (!data) missing.add(url);
    return data;
  };

  /** 把一段文本里的所有匹配逐个换成内联结果（用 split/join 避免 replace 的 $ 特殊含义） */
  const replaceAsync = async (
    source: string,
    pattern: RegExp,
    pick: (match: RegExpMatchArray) => string,
  ): Promise<string> => {
    pattern.lastIndex = 0;
    const matches = [...source.matchAll(pattern)];
    let out = source;
    for (const match of matches) {
      const original = match[0];
      const url = pick(match);
      const data = await resolve(url);
      if (!data) continue;
      const next = original.split(url).join(data);
      out = out.split(original).join(next);
      inlined += 1;
    }
    return out;
  };

  let result = html;

  // ① <img src> / <video poster> / 懒加载 data-src
  result = await replaceAsync(result, ATTRIBUTE_RE, (match) => match[2] ?? match[3] ?? "");

  // ② <style> 块里的 url(...)
  for (const block of [...result.matchAll(STYLE_BLOCK_RE)]) {
    const replaced = await replaceAsync(block[0], CSS_URL_RE, (match) => match[2] ?? "");
    if (replaced !== block[0]) result = result.split(block[0]).join(replaced);
  }

  // ③ style="..." 里的 url(...)：先取出属性值，单独处理里面的 url()，再写回属性
  for (const match of [...result.matchAll(STYLE_ATTR_RE)]) {
    const value = match[1] ?? match[2] ?? "";
    const replaced = await replaceAsync(value, CSS_URL_RE, (item) => item[2] ?? "");
    if (replaced === value) continue;
    const quote = match[1] !== undefined ? '"' : "'";
    const next = `style=${quote}${replaced}${quote}`;
    result = result.split(match[0]).join(next);
  }

  return { html: result, missing: [...missing], inlined };
}
