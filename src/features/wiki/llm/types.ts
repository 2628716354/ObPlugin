/**
 * LLM 模块共享类型与常量。
 *
 * 这里不依赖 obsidian / DOM 之外的东西，设置层、协议层、UI 层都可以安全引用。
 */

/** API 直连协议：OpenAI 兼容 / Anthropic Messages */
export type ProviderId = "openai" | "anthropic";

/** 后端模式：api 直连（当前版本），acp 通用代理（后续版本） */
export type LLMMode = "api" | "acp";

/** 各协议默认接入地址与模型，设置面板与归一化共用，避免两处硬编码漂移 */
export const PROVIDER_DEFAULTS: Record<ProviderId, { baseUrl: string; model: string }> = {
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  anthropic: { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" },
};

export type ChatRole = "system" | "user" | "assistant";

/** /explore 的一轮提问、拷打或直接讲解，复盘时写回短篇 */
export interface ExploreRound {
  kind: "ask" | "grill" | "explain";
  at: number;
  questions: string[];
  answers: string[];
  ai: string;
}

/** 读者对这则探索短篇的掌握档案：grill 严格判级后更新，下次出题优先复测盲点 */
export interface ExploreMastery {
  /** 0–5 级（0 未测 / 完全不会，1 听过术语，2 能跟着理解，3 大部分答对，4 独立掌握，5 能教人/处理边界） */
  level: number;
  /** 最近一轮 grill 判为通过的题数 */
  passed: number;
  /** 最近一轮 grill 的总题数 */
  total: number;
  /** 待复测的盲点，下一轮出题优先覆盖 */
  blindspots: string[];
  /** 已掌握要点，用于出迁移 / 综合题 */
  covered: string[];
  /** 最近一次判级时间 */
  updatedAt: number;
}

/** 已生成但尚未提交作答的 grill 题目；关掉作答弹窗后可原样恢复，不必重新出题 */
export interface PendingExploreGrill {
  at: number;
  questions: string[];
  /** 用户在作答弹窗里写下的草稿；再次打开时预填 */
  answers: string[];
}

/** 挂在探索短篇消息上的元数据；随会话落盘，重开面板后右键菜单仍可用 */
export interface ExploreMeta {
  /** 短篇在 Vault 中的完整路径（位于 wikiRoot/drafts 下） */
  path: string;
  title: string;
  rounds: ExploreRound[];
  /** 已写回短篇的轮次数，避免重复追加 */
  written: number;
  /** 未提交的 grill 题组（可重复打开的二层作答弹窗） */
  pendingGrill?: PendingExploreGrill;
  /** 跨轮次保留的掌握档案（随会话快照落盘） */
  mastery?: ExploreMastery;
}

/** 一条对话消息；content 为纯文本 / Markdown，不做多模态 */
export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** ingest / explore 等本地工具消息：不展示复制 / 插入 / 重新生成 */
  kind?: "ingest" | "explore";
  explore?: ExploreMeta;
  /** 消息创建时间（epoch ms）；旧会话没有该字段，界面不显示时间 */
  at?: number;
}

/** 一次请求的 token 用量；具体字段由各协议尽量填充 */
export interface StreamUsage {
  /** prompt（输入）总 token 数 */
  promptTokens?: number;
  /** 本次生成的 token 数 */
  completionTokens?: number;
  /** 命中缓存的 prompt token 数（DeepSeek prompt_cache_hit_tokens / Anthropic cache_read_input_tokens） */
  cacheHitTokens?: number;
  /** 未命中缓存的 prompt token 数（DeepSeek prompt_cache_miss_tokens） */
  cacheMissTokens?: number;
}

/** 流式输出的最小事件集：增量文本、用量、结束、错误 */
export type StreamEvent =
  | { type: "text"; text: string }
  | { type: "usage"; usage: StreamUsage }
  | { type: "done" }
  | { type: "error"; message: string };

/** 一次流式请求的入参（与具体协议无关，由 provider 转换） */
export interface StreamRequest {
  messages: ChatMessage[];
  model: string;
  apiKey: string;
  baseUrl: string;
  temperature: number;
  maxTokens: number;
  signal?: AbortSignal;
}

/** 协议实现：把统一请求转成各自 HTTP 接口，并产出统一的流式事件 */
export interface LLMProvider {
  readonly id: ProviderId;
  stream(request: StreamRequest): AsyncGenerator<StreamEvent, void, void>;
}
