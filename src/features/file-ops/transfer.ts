/**
 * 把文件搬进 Vault：Vault 内的用 Obsidian API（移动走 renameFile，能自动更新双链），
 * Vault 外的读字节写进来；同名自动加 (1)、(2)，不覆盖已有文件。
 */
import type { App, TAbstractFile } from "obsidian";
import { getNodeRequire } from "../../core/node";
import { ensureParentFolder } from "../../core/vault-fs";
import { fileNameOf, joinVaultPath, nextAvailableName, normalizeVaultPath } from "./paths";

/** 一个待粘贴的源：Vault 内用 vault，Vault 外用 absolute */
export interface TransferSource {
  vault?: string;
  absolute?: string;
}

export interface TransferResult {
  /** 成功数量 */
  done: number;
  /** 失败项（文件名 + 原因） */
  failed: string[];
}

/** 在目标目录里找一个不冲突的 Vault 路径（拖放移动也复用它） */
export function uniqueVaultPath(app: App, folder: string, name: string): string {
  const taken = new Set<string>();
  let candidate = joinVaultPath(folder, name);
  // 逐个试：x.md → x (1).md → x (2).md
  while (app.vault.getAbstractFileByPath(candidate)) {
    taken.add(fileNameOf(candidate));
    candidate = joinVaultPath(folder, nextAvailableName(taken, name));
  }
  return candidate;
}

/**
 * 把 sources 粘贴到 folder。
 * move=true 时源文件在成功后删除（Vault 内走 renameFile，等于真正的移动）。
 */
export async function transferIntoVault(
  app: App,
  sources: TransferSource[],
  folder: string,
  move: boolean,
): Promise<TransferResult> {
  const result: TransferResult = { done: 0, failed: [] };
  const dir = normalizeVaultPath(folder);

  for (const source of sources) {
    try {
      if (source.vault) {
        const file = app.vault.getAbstractFileByPath(normalizeVaultPath(source.vault));
        if (!file) throw new Error("源文件已不存在");
        const destination = uniqueVaultPath(app, dir, fileNameOf(file.path));
        if (move) {
          await app.fileManager.renameFile(file, destination);
        } else {
          await copyInVault(app, file, destination, dir);
        }
      } else if (source.absolute) {
        await copyFromDisk(app, source.absolute, dir, move);
      } else {
        throw new Error("没有可用的源路径");
      }
      result.done += 1;
    } catch (error) {
      const name = source.vault ?? source.absolute ?? "未知文件";
      result.failed.push(`${fileNameOf(name)}：${errorMessageOf(error)}`);
    }
  }

  return result;
}

/** Vault 内复制：文件夹要整棵复制，否则用 Obsidian 的 copy */
async function copyInVault(
  app: App,
  file: TAbstractFile,
  destination: string,
  folder: string,
): Promise<void> {
  const children = (file as { children?: TAbstractFile[] }).children;
  if (children) {
    await app.vault.createFolder(destination).catch(() => undefined);
    for (const child of children) {
      await copyInVault(app, child, joinVaultPath(destination, child.name), folder);
    }
    return;
  }
  await app.vault.copy(file, destination);
}

/** Vault 外复制：读原始字节写进 Vault，保留二进制内容 */
async function copyFromDisk(app: App, absolute: string, folder: string, move: boolean): Promise<void> {
  const req = getNodeRequire();
  if (!req) throw new Error("仅桌面端支持粘贴外部文件");
  const fs = req("fs");

  const bytes: Uint8Array = await fs.promises.readFile(absolute);
  const destination = uniqueVaultPath(app, folder, fileNameOf(absolute));
  await ensureParentFolder(app, destination);

  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  await app.vault.createBinary(destination, buffer);

  if (move) {
    // 剪切：搬过来之后删掉原文件；失败不撤销已写入的文件，只把错误抛给提示
    await fs.promises.rm(absolute, { force: true });
  }
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
