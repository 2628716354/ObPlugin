/**
 * ingest 的 Git 快照工具。
 *
 * 只在 Vault（或上层目录）是 Git 仓库时启用：
 * - ingest 前提交 wiki 相关路径，记录提交 hash；
 * - ingest 后再次提交，并把两个 hash 与变更清单写入 `last-ingest.json`；
 * - 「回滚最近一次 ingest」用 `git checkout <preHash> -- <paths>` 恢复，并删除新建页面。
 *
 * 全部操作都是 best-effort：失败不会打断 ingest，只是回滚不可用。
 */
import { App } from "obsidian";
import { getNodeRequire } from "../../../core/node";
import { normalizeVaultPath } from "../logic/paths";

const LAST_INGEST_FILE = "last-ingest.json";
const HISTORY_FILE = "ingest-history.json";
/** 最多保留多少次 ingest 记录，供对话里的「查看改动」随时取 diff */
const HISTORY_LIMIT = 30;

export interface IngestSnapshotRecord {
  /** 本次 ingest 的唯一 id */
  id: string;
  /** 记录时间 */
  at: number;
  /** 本次 ingest 的说明（单篇路径或「批量素材」） */
  label: string;
  /** 对应的对话消息内容，用于重启后仍能找回 diff */
  message?: string;
  /** Vault 根目录（git -C 的基准） */
  base: string;
  /** 参与快照的 Vault 相对路径 */
  paths: string[];
  preHash: string;
  postHash: string;
  /** ingest 期间新建的页面（回滚时删除） */
  created: string[];
  updated: string[];
  deleted: string[];
  /**
   * ingest 期间 raw → legacy 的归档移动（可选，旧记录没有）。
   * raw/legacy 不进 Git 快照（否则每次都要把整个归档目录加进提交），
   * 回滚时按这份清单把素材搬回 raw，避免「页面回滚了、素材却留在 legacy」。
   */
  moved?: { from: string; to: string }[];
}

interface ChildProcessModule {
  execFileSync(
    file: string,
    args: string[],
    options: { encoding: "utf8"; windowsHide?: boolean },
  ): string;
}

interface FsModule {
  existsSync(path: string): boolean;
  rmSync(path: string, options?: { force?: boolean }): void;
}

/** Vault 在磁盘上的绝对路径；移动端没有 getBasePath 时返回空串 */
export function resolveBasePath(app: App): string {
  const adapter = app.vault.adapter as unknown as { getBasePath?: () => string };
  return typeof adapter.getBasePath === "function" ? adapter.getBasePath() : "";
}

export class VaultGit {
  private repoPrefix: string | null = null;

  private constructor(private readonly base: string) {}

  /** Vault 目录不在 Git 仓库内时返回 null */
  static detect(base: string): VaultGit | null {
    if (!base.trim()) return null;
    const git = new VaultGit(base);
    try {
      const inside = git.exec(["rev-parse", "--is-inside-work-tree"]).trim();
      return inside === "true" ? git : null;
    } catch {
      return null;
    }
  }

  head(): string | null {
    try {
      return this.exec(["rev-parse", "HEAD"]).trim() || null;
    } catch {
      return null;
    }
  }

  /** 两个提交之间某个文件的差异文本；取不到时返回空串 */
  diff(from: string, to: string, path: string): string {
    try {
      return this.exec([
        "diff",
        "--no-color",
        from,
        to,
        "--",
        normalizeVaultPath(path),
      ]).trim();
    } catch (error) {
      console.warn("[obplugin] 读取 Git diff 失败", error);
      return "";
    }
  }

  /** 读取某个提交里的文件内容（用于渲染改前 / 改后 Markdown）；不存在时返回 null */
  show(commit: string, path: string): string | null {
    try {
      return this.exec(["show", `${commit}:${this.prefix()}${normalizeVaultPath(path)}`]);
    } catch {
      return null;
    }
  }

  /** Vault 相对仓库根的路径前缀（Vault 是仓库子目录时可能非空） */
  private prefix(): string {
    if (this.repoPrefix !== null) return this.repoPrefix;
    try {
      this.repoPrefix = this.exec(["rev-parse", "--show-prefix"]).trim();
    } catch {
      this.repoPrefix = "";
    }
    return this.repoPrefix;
  }

  /**
   * 只提交指定路径的工作区内容（不会带上其它已暂存改动）。
   * 路径不存在或无变化时返回当前 HEAD（空仓库可能为 null）。
   */
  commitPaths(paths: string[], message: string): string | null {
    const fs = this.fs();
    const list = paths
      .map((path) => normalizeVaultPath(path))
      .filter((path) => path && fs.existsSync(this.absolute(path)));
    if (list.length === 0) return this.head();

    try {
      this.exec(["add", "-A", "--", ...list]);
    } catch {
      // 路径全被忽略或无法加入时继续用 HEAD 作为快照
    }
    try {
      this.exec(["commit", "-m", message, "--", ...list]);
    } catch {
      // 没有变化时 git 返回非 0，属正常情况
    }
    return this.head();
  }

  /**
   * 把指定路径恢复到 commit 的状态，并删除 ingest 期间新建的文件。
   * 不会执行 hard reset，恢复内容会以工作区改动形式出现，方便用户检查。
   */
  rollback(
    commit: string,
    paths: string[],
    created: string[],
  ): { restored: number; removed: number } {
    let restored = 0;
    for (const path of paths.map((item) => normalizeVaultPath(item)).filter(Boolean)) {
      try {
        this.exec(["checkout", commit, "--", path]);
        restored += 1;
      } catch {
        // 该路径在快照提交中不存在（例如首次 ingest 前没有 tags.md）
      }
    }

    const fs = this.fs();
    let removed = 0;
    for (const path of created) {
      const absolute = this.absolute(path);
      try {
        if (fs.existsSync(absolute)) {
          fs.rmSync(absolute, { force: true });
          removed += 1;
        }
      } catch {
        // 单个文件失败不影响其它文件
      }
    }

    if (restored === 0 && removed === 0) {
      throw new Error("快照中没有可恢复的内容（可能已被后续提交覆盖）");
    }
    return { restored, removed };
  }

  private exec(args: string[]): string {
    const nodeRequire = getNodeRequire();
    if (!nodeRequire) throw new Error("Git 快照仅桌面端支持");
    const child = nodeRequire("child_process") as ChildProcessModule;
    return child.execFileSync(
      "git",
      [
        // 仓库可能没配 user.name / user.email，快照提交用固定身份
        "-c",
        "user.name=ObPlugin",
        "-c",
        "user.email=obplugin@localhost",
        "-C",
        this.base,
        ...args,
      ],
      { encoding: "utf8", windowsHide: true },
    );
  }

  private fs(): FsModule {
    const nodeRequire = getNodeRequire();
    if (!nodeRequire) throw new Error("Git 快照仅桌面端支持");
    return nodeRequire("fs") as FsModule;
  }

  private absolute(vaultPath: string): string {
    const base = this.base.replace(/\\/g, "/").replace(/\/+$/, "");
    return `${base}/${normalizeVaultPath(vaultPath)}`;
  }
}

function recordPath(app: App, pluginId: string): string {
  return `${app.vault.configDir}/plugins/${pluginId}/${LAST_INGEST_FILE}`;
}

export async function readLastIngest(
  app: App,
  pluginId: string,
): Promise<IngestSnapshotRecord | null> {
  try {
    const adapter = app.vault.adapter;
    const path = recordPath(app, pluginId);
    if (!(await adapter.exists(path))) return null;
    return JSON.parse(await adapter.read(path)) as IngestSnapshotRecord;
  } catch (error) {
    console.warn("[obplugin] 读取 ingest 快照记录失败", error);
    return null;
  }
}

export async function writeLastIngest(
  app: App,
  pluginId: string,
  record: IngestSnapshotRecord,
): Promise<void> {
  try {
    await app.vault.adapter.write(recordPath(app, pluginId), JSON.stringify(record, null, 2));
  } catch (error) {
    console.warn("[obplugin] 写入 ingest 快照记录失败", error);
  }
}

function historyPath(app: App, pluginId: string): string {
  return `${app.vault.configDir}/plugins/${pluginId}/${HISTORY_FILE}`;
}

/** 最近若干次 ingest 的快照记录（新→旧），用于重启后仍可从 Git 取 diff */
export async function readIngestHistory(
  app: App,
  pluginId: string,
): Promise<IngestSnapshotRecord[]> {
  try {
    const adapter = app.vault.adapter;
    const path = historyPath(app, pluginId);
    if (!(await adapter.exists(path))) return [];
    const data = JSON.parse(await adapter.read(path)) as unknown;
    return Array.isArray(data) ? (data as IngestSnapshotRecord[]) : [];
  } catch (error) {
    console.warn("[obplugin] 读取 ingest 历史失败", error);
    return [];
  }
}

export async function appendIngestHistory(
  app: App,
  pluginId: string,
  record: IngestSnapshotRecord,
): Promise<IngestSnapshotRecord[]> {
  const list = [record, ...(await readIngestHistory(app, pluginId))].slice(0, HISTORY_LIMIT);
  try {
    await app.vault.adapter.write(historyPath(app, pluginId), JSON.stringify(list, null, 2));
  } catch (error) {
    console.warn("[obplugin] 写入 ingest 历史失败", error);
  }
  return list;
}
