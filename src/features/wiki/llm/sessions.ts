/**
 * 会话存储：纯内存操作 + 可序列化快照。
 *
 * 持久化交给调用方（对话视图写到插件目录的 llm-sessions.json），
 * 这样单测不需要文件系统，也能自由替换时钟与 id 生成器。
 */
import { randomId } from "../../../core/id";
import { isRecord } from "../../../core/object";
import {
  cloneExploreMeta,
  LEGACY_EXPLORE_ENTRY_MARK,
  normalizeExploreMeta,
  renderExploreChatEntry,
} from "../logic/explore";
import { hasParentSegment } from "../logic/paths";
import type { ChatMessage, ChatRole } from "./types";

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  /** 本会话使用的后端，如 `api:deepseek` / `acp:deepseek-harness`；为空时跟随全局设置 */
  backend?: string;
  /** 由哪个会话分支而来（可选） */
  forkFrom?: { sessionId: string; messageIndex: number };
  /**
   * 探索短篇专属追问会话：值为短篇路径。
   * 文档内追问只进入带该标记的独立会话，不混进执行命令的主对话。
   */
  explorePath?: string;
}

export interface SessionSnapshot {
  version: 1;
  activeId: string | null;
  sessions: ChatSession[];
}

export const DEFAULT_SESSION_TITLE = "新对话";
const TITLE_LIMIT = 24;

function isRole(value: unknown): value is ChatRole {
  return value === "system" || value === "user" || value === "assistant";
}

function cloneSession(session: ChatSession): ChatSession {
  return {
    ...session,
    messages: session.messages.map((message) => ({
      ...message,
      ...(message.explore ? { explore: cloneExploreMeta(message.explore) } : {}),
    })),
    ...(session.forkFrom ? { forkFrom: { ...session.forkFrom } } : {}),
  };
}

/** 从第一条用户消息生成标题：去掉 Markdown 标记、压缩空白、截断 */
function makeTitle(content: string): string {
  const cleaned = content
    .replace(/^[#>\-*\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return DEFAULT_SESSION_TITLE;
  return cleaned.length > TITLE_LIMIT ? `${cleaned.slice(0, TITLE_LIMIT)}…` : cleaned;
}

function normalizeSession(value: unknown): ChatSession | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (typeof data.id !== "string" || !data.id) return null;

  const messages: ChatMessage[] = Array.isArray(data.messages)
    ? data.messages
        .filter(
          (item): item is { role: ChatRole; content: string } =>
            item !== null &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            isRole((item as Record<string, unknown>).role) &&
            typeof (item as Record<string, unknown>).content === "string",
        )
        .map((item) => {
          const data = item as Record<string, unknown>;
          const message: ChatMessage = { role: item.role, content: item.content };
          if (typeof data.at === "number" && Number.isFinite(data.at) && data.at > 0) {
            message.at = data.at;
          }
          if (data.kind === "ingest" || data.kind === "explore") message.kind = data.kind;
          if (message.kind === "explore") {
            const meta = normalizeExploreMeta(data.explore);
            if (meta) {
              message.explore = meta;
              // 旧版把短篇全文塞在消息里：正文已落盘，恢复时压成入口，避免持续污染上下文
              if (item.content.includes(LEGACY_EXPLORE_ENTRY_MARK)) {
                message.content = renderExploreChatEntry(meta);
              }
            }
          }
          return message;
        })
    : [];

  const createdAt = typeof data.createdAt === "number" && Number.isFinite(data.createdAt)
    ? data.createdAt
    : 0;
  const updatedAt = typeof data.updatedAt === "number" && Number.isFinite(data.updatedAt)
    ? data.updatedAt
    : createdAt;

  const session: ChatSession = {
    id: data.id,
    title:
      typeof data.title === "string" && data.title.trim()
        ? data.title.trim()
        : DEFAULT_SESSION_TITLE,
    createdAt,
    updatedAt,
    messages,
  };

  if (typeof data.backend === "string" && /^(api|acp):[A-Za-z0-9._-]+$/.test(data.backend)) {
    session.backend = data.backend;
  }

  const fork = data.forkFrom;
  if (isRecord(fork)) {
    if (typeof fork.sessionId === "string" && typeof fork.messageIndex === "number") {
      session.forkFrom = {
        sessionId: fork.sessionId,
        messageIndex: Math.max(0, Math.round(fork.messageIndex)),
      };
    }
  }

  if (typeof data.explorePath === "string" && data.explorePath.trim()) {
    const explorePath = data.explorePath.trim();
    if (!hasParentSegment(explorePath)) session.explorePath = explorePath;
  }

  return session;
}

export class SessionStore {
  private sessions: ChatSession[] = [];
  private activeId: string | null = null;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly makeId: () => string = randomId,
  ) {}

  /** 从磁盘快照恢复；任何非法数据都被安全丢弃，不会抛错 */
  static fromSnapshot(raw: unknown, now = Date.now, makeId = randomId): SessionStore {
    const store = new SessionStore(now, makeId);
    if (!isRecord(raw)) return store;

    const data = raw;
    const list = Array.isArray(data.sessions) ? data.sessions : [];
    for (const item of list) {
      const session = normalizeSession(item);
      if (session) store.sessions.push(session);
    }

    const active = typeof data.activeId === "string" ? data.activeId : null;
    store.activeId = store.sessions.some((session) => session.id === active)
      ? active
      : (store.sessions[0]?.id ?? null);

    return store;
  }

  toSnapshot(): SessionSnapshot {
    return {
      version: 1,
      activeId: this.activeId,
      sessions: this.sessions.map(cloneSession),
    };
  }

  list(): ChatSession[] {
    return this.sessions;
  }

  get(id: string): ChatSession | undefined {
    return this.sessions.find((session) => session.id === id);
  }

  active(): ChatSession | null {
    return this.activeId ? (this.get(this.activeId) ?? null) : null;
  }

  setActive(id: string): boolean {
    if (!this.get(id)) return false;
    this.activeId = id;
    return true;
  }

  create(title = DEFAULT_SESSION_TITLE, backend?: string, explorePath?: string): ChatSession {
    const timestamp = this.now();
    const session: ChatSession = {
      id: this.makeId(),
      title: title.trim() || DEFAULT_SESSION_TITLE,
      createdAt: timestamp,
      updatedAt: timestamp,
      messages: [],
    };
    if (backend) session.backend = backend;
    if (explorePath) session.explorePath = explorePath;
    this.sessions.unshift(session);
    this.activeId = session.id;
    return session;
  }

  /** 记录本会话选择的后端；下一条消息生效 */
  setBackend(id: string, backend: string): void {
    const session = this.get(id);
    if (!session) return;
    session.backend = backend;
    session.updatedAt = this.now();
  }

  rename(id: string, title: string): void {
    const session = this.get(id);
    if (!session) return;
    const value = title.trim();
    session.title = value ? value.slice(0, TITLE_LIMIT) : DEFAULT_SESSION_TITLE;
    session.updatedAt = this.now();
  }

  remove(id: string): void {
    const index = this.sessions.findIndex((session) => session.id === id);
    if (index === -1) return;
    this.sessions.splice(index, 1);
    if (this.activeId === id) {
      this.activeId = this.sessions[0]?.id ?? null;
    }
  }

  /**
   * 从指定消息位置分支：复制 [0, at) 的消息到新会话。
   * at 超出范围时按消息总数处理。
   */
  fork(id: string, at: number, title?: string): ChatSession | null {
    const source = this.get(id);
    if (!source) return null;

    const cut = Math.max(0, Math.min(source.messages.length, Math.round(at)));
    const copy = cloneSession(source);
    copy.id = this.makeId();
    copy.title = title?.trim() || `${source.title} (分支)`;
    copy.createdAt = this.now();
    copy.updatedAt = copy.createdAt;
    copy.messages = copy.messages.slice(0, cut);
    copy.forkFrom = { sessionId: source.id, messageIndex: cut };

    this.sessions.unshift(copy);
    this.activeId = copy.id;
    return copy;
  }

  /** 追加消息；若这是第一条用户消息，自动用其内容作为会话标题 */
  append(id: string, message: ChatMessage): ChatMessage | null {
    const session = this.get(id);
    if (!session) return null;

    const firstUser = message.role === "user" && !session.messages.some((item) => item.role === "user");
    const stored: ChatMessage = {
      role: message.role,
      content: message.content,
      at: message.at ?? this.now(),
      ...(message.kind ? { kind: message.kind } : {}),
      ...(message.explore ? { explore: cloneExploreMeta(message.explore) } : {}),
    };
    session.messages.push(stored);
    session.updatedAt = this.now();
    if (firstUser && session.title === DEFAULT_SESSION_TITLE) {
      session.title = makeTitle(message.content);
    }
    return stored;
  }

  /** 删除从 length 开始的所有消息（重新生成时用） */
  truncate(id: string, length: number): void {
    const session = this.get(id);
    if (!session) return;
    const cut = Math.max(0, Math.min(session.messages.length, Math.round(length)));
    session.messages = session.messages.slice(0, cut);
    session.updatedAt = this.now();
  }
}
