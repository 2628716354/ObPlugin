/**
 * Vault 目录操作的小工具。
 *
 * `adapter.mkdir` 不保证递归创建，而「导出目录不存在时自动创建」这类承诺必须在
 * 调用方之外补一层。之前导出、Wiki 页面写入、ACP 直写、`/init` 脚手架各抄了一份
 * 逐级建目录的循环，现在算法收敛到这里（`folderChain` 是纯函数，便于单测）。
 */
import type { App } from "obsidian";
import { getNodeRequire } from "./node";
import { unifySlashes } from "./paths";

/** Vault 在磁盘上的绝对路径（移动端 / 非文件系统适配器返回空串） */
export function vaultBasePath(app: App): string {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  return typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
}

/** Vault 相对路径 → 磁盘绝对路径（移动端 / 非文件系统适配器返回 null） */
export function absoluteVaultPath(app: App, vaultPath: string): string | null {
  const base = vaultBasePath(app);
  if (!base) return null;

  const req = getNodeRequire();
  if (!req) return null;
  try {
    return req("path").join(base, vaultPath);
  } catch {
    return null;
  }
}

function normalizeDir(dir: string): string {
  return unifySlashes(dir)
    .split("/")
    .filter((segment) => segment && segment !== ".")
    .join("/");
}

/** 目录 → 需要逐级创建的路径列表（从浅到深），空目录返回空数组 */
export function folderChain(dir: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const segment of normalizeDir(dir).split("/")) {
    if (!segment) continue;
    current = current ? `${current}/${segment}` : segment;
    out.push(current);
  }
  return out;
}

/** 文件路径 → 它所在目录的逐级列表（去掉文件名那一段） */
export function parentFolderChain(filePath: string): string[] {
  const segments = normalizeDir(filePath).split("/");
  segments.pop();
  return folderChain(segments.join("/"));
}

/** 逐级补齐每一层目录（已存在则跳过；传空串直接返回） */
export async function ensureVaultFolder(app: App, dir: string): Promise<void> {
  for (const folder of folderChain(dir)) {
    if (!(await app.vault.adapter.exists(folder))) {
      await app.vault.adapter.mkdir(folder);
    }
  }
}

/** 按文件路径补齐它所在的目录（写文件前调用） */
export async function ensureParentFolder(app: App, filePath: string): Promise<void> {
  for (const folder of parentFolderChain(filePath)) {
    if (!(await app.vault.adapter.exists(folder))) {
      await app.vault.adapter.mkdir(folder);
    }
  }
}
