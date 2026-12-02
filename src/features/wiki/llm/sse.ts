/**
 * 增量 SSE 解析。
 *
 * fetch 的 body 是分块到达的，一次 chunk 可能只包含半行、半条消息；
 * 这里按 `\n\n` 切分完整消息，未完成的留在缓冲区，等后续 chunk 补齐。
 * 只实现 LLM 接口用到的字段：event / data，忽略注释与 id/retry 等字段。
 */

export interface SSEMessage {
  /** event 字段，缺省时 undefined（OpenAI 兼容接口通常不写） */
  event?: string;
  /** 多行 data 用换行拼接 */
  data: string;
}

/** 解析一条完整消息块（不含结尾空行） */
function parseBlock(block: string): SSEMessage | null {
  let event: string | undefined;
  const data: string[] = [];

  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    // SSE 规范：冒号后的第一个空格不属于内容
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }

  if (data.length === 0) return null;
  return event === undefined ? { data: data.join("\n") } : { event, data: data.join("\n") };
}

export class SSEParser {
  private buffer = "";

  /** 追加一块文本，返回本次解析出的完整消息 */
  push(chunk: string): SSEMessage[] {
    // 统一换行；跨 chunk 的 \r\n 也会在这里被拼成 \n\n
    this.buffer = (this.buffer + chunk).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const messages: SSEMessage[] = [];
    let boundary = this.buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      const message = parseBlock(block);
      if (message) messages.push(message);
      boundary = this.buffer.indexOf("\n\n");
    }
    return messages;
  }

  /** 流结束时把缓冲区里没有结尾空行的最后一条消息也解析出来 */
  flush(): SSEMessage[] {
    if (!this.buffer.trim()) {
      this.buffer = "";
      return [];
    }
    const message = parseBlock(this.buffer);
    this.buffer = "";
    return message ? [message] : [];
  }
}

/** 把 Response.body 逐块读成 SSE 消息；调用方负责捕获网络错误与中断 */
export async function* iterateSSE(response: Response): AsyncGenerator<SSEMessage, void, void> {
  const body = response.body;
  if (!body) throw new Error("响应没有可读取的流");

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SSEParser();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const message of parser.push(decoder.decode(value, { stream: true }))) {
        yield message;
      }
    }
    // 冲掉解码器里可能残留的多字节字符
    const tail = decoder.decode();
    if (tail) {
      for (const message of parser.push(tail)) yield message;
    }
    for (const message of parser.flush()) yield message;
  } finally {
    reader.releaseLock();
  }
}
