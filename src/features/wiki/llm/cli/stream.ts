/**
 * CLI stream-json 传输层（纯协议解析，不依赖 obsidian / DOM）。
 *
 * 目前用于后续接入 Codex / Gemini / Qwen 等非 ACP 运行时：
 * 这些 CLI 通过 stdout 输出逐行 JSON，本模块负责拆行与提取文本。
 */

export type CliAgentKind = "claude" | "codex" | "gemini" | "qwen";

/** 增量 JSONL 解码：处理跨 chunk、CRLF 与残留半行 */
export class JsonLineDecoder {
  private buffer = "";

  push(chunk: string): unknown[] {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    return lines.map((line) => parseLine(line)).filter((item) => item !== null);
  }

  flush(): unknown[] {
    const rest = this.buffer;
    this.buffer = "";
    const parsed = parseLine(rest);
    return parsed === null ? [] : [parsed];
  }
}

function parseLine(line: string): unknown | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

interface ClaudeMessageEvent {
  type?: string;
  message?: { content?: { type?: string; text?: string }[] };
  result?: string;
  item?: { type?: string; text?: string };
}

/** 从一行 CLI 事件中提取助手文本；没有可展示文本时返回 null */
export function extractCliText(agent: CliAgentKind, event: unknown): string | null {
  if (event === null || typeof event !== "object") return null;
  const data = event as ClaudeMessageEvent;

  if (agent === "claude" || agent === "gemini" || agent === "qwen") {
    if (data.type === "assistant" && Array.isArray(data.message?.content)) {
      const text = data.message.content
        .filter((block) => block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("");
      return text || null;
    }
    if (data.type === "result" && typeof data.result === "string") {
      return data.result || null;
    }
    return null;
  }

  // Codex：item.completed / item.updated 里携带 agent_message
  if (data.item?.type === "agent_message" && typeof data.item.text === "string") {
    return data.item.text || null;
  }
  return null;
}
