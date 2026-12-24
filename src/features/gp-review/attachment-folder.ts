/**
 * 读取 Obsidian 的「附件默认存放路径」，与压缩包导入保持同一套规则与兜底。
 */
import type { App } from "obsidian";
import { resolveAttachmentFolder } from "../zip-import/core";

/** 读 `attachmentFolderPath`（不认时兜底 `.obsidian/app.json`）并归一成 Vault 相对目录 */
export async function readGpAttachmentFolder(app: App): Promise<string> {
  const vault = app.vault as unknown as { getConfig?: (key: string) => unknown };
  let raw: unknown;
  if (typeof vault.getConfig === "function") {
    try {
      raw = vault.getConfig("attachmentFolderPath");
    } catch {
      raw = undefined;
    }
  }
  if (typeof raw !== "string" || !raw.trim()) {
    try {
      const parsed = JSON.parse(await app.vault.adapter.read(".obsidian/app.json")) as Record<
        string,
        unknown
      >;
      if (typeof parsed.attachmentFolderPath === "string") raw = parsed.attachmentFolderPath;
    } catch {
      /* 读不到就按 Vault 根目录处理 */
    }
  }
  return resolveAttachmentFolder(typeof raw === "string" ? raw : "");
}
