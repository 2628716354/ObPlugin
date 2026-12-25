/**
 * Obsidian「附件默认存放路径」的读取与归一。
 *
 * 压缩包导入与 GP 复盘上传截图都要把新附件写进 Obsidian 指定的附件目录；
 * 之前两处各写了一份 `getConfig("attachmentFolderPath")` + 兜底读 `.obsidian/app.json`
 * 的实现，现在统一收在这里，避免两边兜底规则分叉。
 */
import type { App } from "obsidian";
import { unifySlashes } from "./paths";

/** 把 Obsidian `attachmentFolderPath` 归一成 Vault 相对目录；无效 / 指向根时返回空串 */
export function resolveAttachmentFolder(raw: string | null | undefined): string {
  const trimmed = unifySlashes(raw ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || trimmed === "." || trimmed === "./") return "";
  const segments = trimmed.split("/").filter((segment) => segment && segment !== ".");
  if (segments.some((segment) => segment === "..")) return "";
  return segments.join("/");
}

/** 读取 Obsidian 的「附件默认存放路径」（不认时兜底 `.obsidian/app.json`）并归一成 Vault 相对目录 */
export async function readAttachmentFolder(app: App): Promise<string> {
  const vault = app.vault as unknown as { getConfig?: (key: string) => unknown };
  let raw: unknown;
  if (typeof vault.getConfig === "function") {
    try {
      raw = vault.getConfig("attachmentFolderPath");
    } catch {
      raw = undefined;
    }
  }
  // 老版本 / 移动端 / getConfig 不认这个 key 时兜底读 .obsidian/app.json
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
