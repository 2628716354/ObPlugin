/**
 * 命令层依赖的对话视图契约。
 *
 * 命令模块（`commands/`）只通过宿主公开成员工作；此前它们 `import type { LlmChatView }`
 * 反向依赖 `ui/llm-chat-view.ts`，而视图又 value-import `commands/` 执行斜杠命令，
 * 形成 `view → commands → view` 的类型环。把契约与快照类型放在这里后：
 * - `ui/llm-chat-view.ts` 实现 `LlmChatHost`（`implements` 由编译器校验保持同步）；
 * - `commands/*` 只依赖本文件；
 * - 新增命令需要宿主新能力时，先补 `LlmChatHost`，再在视图上实现。
 */
import type { App, TFile } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import type { ChatSession, SessionStore } from "../llm/sessions";
import type { ChatMessage } from "../llm/types";
import type { AcpController } from "../ui/acp-controller";
import type { IngestChange } from "../ui/chat-utils";
import type { VaultGit } from "../ui/vault-git";
import type { WikiService } from "../ui/wiki-service";

/** wiki 指令执行前后的 Git 快照句柄 */
export interface PendingWikiSnapshot {
  id: string;
  git: VaultGit;
  base: string;
  paths: string[];
  label: string;
  preHash: string;
  before: Record<string, string>;
  moved: { from: string; to: string }[];
}

/** 斜杠命令可见的对话视图能力（`LlmChatView` 实现此接口） */
export interface LlmChatHost {
  app: App;
  readonly plugin: FeatureHost;
  readonly wiki: WikiService;
  store: SessionStore;
  streaming: boolean;
  ingesting: boolean;
  acp: AcpController | null;
  acpControllers: Map<string, AcpController>;
  gitHintShown: boolean;
  currentBackendId(): string;
  renderMessages(): void;
  setPending(text: string): void;
  updatePendingText(text: string): void;
  clearPending(): void;
  rememberChanges(content: string, changes: IngestChange[]): void;
  scrollToBottom(): void;
  finishLocal(session: ChatSession, content: string, kind?: "ingest"): void;
  resolveNote(arg: string): TFile | null;
  runScoped(session: ChatSession, prompt: string): Promise<string>;
  saveSessions(): Promise<void>;
  beginTask(): void;
  endTask(): void;
  assertActive(): void;
  beginWikiSnapshot(
    label: string,
    readyBefore?: Record<string, string>,
  ): Promise<PendingWikiSnapshot | null>;
  finishWikiSnapshot(pending: PendingWikiSnapshot | null, message: string): Promise<void>;
  openWikiLink(href: string): Promise<void>;
  requestText(
    prompt: string,
    backendId?: string,
    onProgress?: (status: string) => void,
    maxTokens?: number,
    onChars?: (chars: number) => void,
  ): Promise<string>;
  collectAcpSummary(
    runtimeId: string,
    prompt: string,
    onProgress?: (status: string) => void,
    signal?: AbortSignal,
    onChars?: (chars: number) => void,
  ): Promise<string>;
}
