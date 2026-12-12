/**
 * 运行时根目录与旧数据迁移（仅桌面端）。
 *
 * 默认放在 `D:\.obplugin`（C 盘空间紧张时用户明确要求），没有 D 盘才退回 `~/.obplugin`。
 * 旧版本把 ACP 运行时放在 `~/.obplugin/runtime`、AnyToMd 运行时放在插件目录的 `bin/anydoc`，
 * 首次解析路径时整体搬一次；搬不动（被占用等）就继续用旧目录，不影响已装好的运行时。
 */
import { getNodeRequire } from "./node";

/** 解析结果缓存：目录不会中途变化，避免每次都查盘 */
let rootCache: string | null = null;
/** 已经搬过的「旧目录 → 新目录」，避免重复搬运 */
const migrated = new Set<string>();

interface FsApi {
  existsSync(path: string): boolean;
  mkdirSync(path: string, options: { recursive: boolean }): unknown;
  renameSync(from: string, to: string): void;
  cpSync(from: string, to: string, options: { recursive: boolean }): void;
  rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
}

function fsApi(): FsApi | null {
  const require = getNodeRequire();
  if (!require) return null;
  return require("fs") as FsApi;
}

/** 运行时根目录绝对路径；非桌面端返回空串 */
export function runtimeRoot(): string {
  if (rootCache) return rootCache;

  const fs = fsApi();
  if (!fs) return "";

  const require = getNodeRequire();
  if (!require) return "";
  const os = require("os") as { homedir(): string };

  let root = "";
  // Windows：优先 D 盘根目录，避开系统盘；没有 D 盘再退回用户目录
  if (process.platform === "win32" && fs.existsSync("D:\\")) root = "D:\\.obplugin";
  if (!root) root = `${os.homedir().replace(/[\\/]+$/, "")}/.obplugin`;

  try {
    fs.mkdirSync(root, { recursive: true });
  } catch {
    return "";
  }
  rootCache = root;
  return root;
}

/**
 * 把旧目录整体搬到新目录：新目录已存在就跳过（不覆盖已装好的），
 * 搬失败（跨盘 rename 失败等）时退化成递归复制 + 删除，仍然失败就留着不动。
 */
export function migrateDirectoryOnce(from: string, to: string): void {
  const fs = fsApi();
  if (!fs || !from || !to || from === to) return;

  const key = `${from}->${to}`;
  if (migrated.has(key)) return;
  migrated.add(key);

  try {
    if (!fs.existsSync(from) || fs.existsSync(to)) return;
    const parent = to.replace(/[\\/][^\\/]+$/, "");
    try {
      fs.mkdirSync(parent, { recursive: true });
    } catch {
      /* 父目录建不出来，rename 会失败并走下面的复制分支 */
    }
    try {
      fs.renameSync(from, to);
    } catch {
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true, force: true });
    }
  } catch {
    /* 迁移失败不影响已有运行时：调用方继续用原目录 */
  }
}
