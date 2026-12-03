/**
 * Wiki 初始化：确定性地创建目录与 index / log。
 * 不调用 AI，重复执行安全（已存在的文件跳过）。
 */
import { renderIndex } from "./indexgen";
import { LOG_HEADER } from "./log";
import { WIKI_DIRS, WIKI_INDEX_FILE, WIKI_LOG_FILE, joinVaultPath } from "./paths";

export interface WikiIO {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  write(path: string, data: string): Promise<void>;
  read(path: string): Promise<string>;
}

export interface WikiInitResult {
  created: string[];
  skipped: string[];
}

/** 创建目录（默认 raw / wiki / drafts / legacy）与 index.md、log.md */
export async function initWiki(
  io: WikiIO,
  root: string,
  now: number = Date.now(),
  dirs: readonly string[] = Object.values(WIKI_DIRS),
): Promise<WikiInitResult> {
  const created: string[] = [];
  const skipped: string[] = [];

  for (const name of new Set(dirs)) {
    if (!name.trim()) continue;
    const path = joinVaultPath(root, name);
    if (await io.exists(path)) {
      skipped.push(path);
    } else {
      // 根目录可能是多级路径，先逐级补齐父目录
      await ensureParent(io, path);
      await io.mkdir(path);
      created.push(path);
    }
  }

  const files: { path: string; content: string }[] = [
    { path: joinVaultPath(root, WIKI_INDEX_FILE), content: renderIndex([], now) },
    { path: joinVaultPath(root, WIKI_LOG_FILE), content: LOG_HEADER },
  ];

  for (const file of files) {
    if (await io.exists(file.path)) {
      skipped.push(file.path);
      continue;
    }
    await ensureParent(io, file.path);
    await io.write(file.path, file.content);
    created.push(file.path);
  }

  return { created, skipped };
}

async function ensureParent(io: WikiIO, path: string): Promise<void> {
  const segments = path.split("/");
  segments.pop();
  if (segments.length === 0) return;
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    if (!(await io.exists(current))) await io.mkdir(current);
  }
}
