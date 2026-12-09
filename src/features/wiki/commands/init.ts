/**
 * /init 命令实现（从 ui/llm-chat-view.ts 拆出）。
 * 只做本地目录初始化，前后快照仍由宿主提供。
 */
import { errorMessage } from "../ui/chat-utils";
import { WIKI_DIRS } from "../logic/paths";
import type { ChatSession } from "../llm/sessions";
import type { LlmChatView, PendingWikiSnapshot } from "../ui/llm-chat-view";

export async function runInit(host: LlmChatView, session: ChatSession, _arg: string): Promise<void> {
  let snapshot: PendingWikiSnapshot | null = null;
  let message = "";
  try {
    snapshot = await host.beginWikiSnapshot("初始化");
    const result = await host.wiki.ensure();
    await host.wiki.appendLog("init", `初始化完成，新建 ${result.created.length} 项`);
    message = [
      "Wiki 已初始化。",
      "",
      `- 根目录：\`${host.wiki.root() || "Vault 根目录"}\``,
      `- 子目录：${Object.values(WIKI_DIRS).join(" / ")}`,
      `- 新建：${result.created.length} 项`,
      `- 已存在跳过：${result.skipped.length} 项`,
      "",
      "接下来把素材放进 raw，用 `/ingest` 批量整理，或 `/query 问题` 提问。",
    ].join("\n");
  } catch (error) {
    message = `初始化失败：${errorMessage(error)}`;
  } finally {
    await host.finishWikiSnapshot(snapshot, message);
    host.finishLocal(session, message);
  }
}
