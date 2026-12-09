/**
 * Wiki 斜杠命令注册表：每个命令一个模块，view 只负责会话准备与分派。
 * 新增命令时在这里挂一行 runner，并在 logic/slash.ts 补元数据即可。
 */
import type { ChatSession } from "../llm/sessions";
import type { WikiCommandName } from "../logic/slash";
import type { LlmChatView } from "../ui/llm-chat-view";
import { runExplore, showExploreMenu } from "./explore";
import { runInit } from "./init";
import { runIngest } from "./ingest";
import { runLint } from "./lint";
import { runQuery } from "./query";

export type CommandRunner = (
  host: LlmChatView,
  session: ChatSession,
  arg: string,
) => Promise<void>;

export const COMMAND_RUNNERS: Record<WikiCommandName, CommandRunner> = {
  ingest: runIngest,
  explore: runExplore,
  query: runQuery,
  lint: runLint,
  init: runInit,
};

/** explore 的右键菜单由命令模块自己渲染，视图在消息上绑定时调用 */
export { showExploreMenu };
