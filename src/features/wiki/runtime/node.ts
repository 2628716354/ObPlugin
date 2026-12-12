/**
 * ACP 运行时的 Node 抽象与文件助手。
 *
 * 只在这里集中 Node 类型与 fs 操作，便于桌端/移动端点守卫，也让上层
 * detect / install / launch 不直接接触具体 Node API。
 */
import { unzipSync } from "fflate";
import { getNodeRequire } from "../../../core/node";
import { migrateDirectoryOnce, runtimeRoot } from "../../../core/runtime-root";
import { ACP_RUNTIME_VERSION } from "./agent";

interface DirentLike {
  name: string;
  isDirectory(): boolean;
}

export interface NodeApi {
  fs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options: { recursive: boolean }): void;
    readFileSync(path: string): Uint8Array;
    writeFileSync(path: string, data: Uint8Array): void;
    readdirSync(path: string, options: { withFileTypes: true }): DirentLike[];
    unlinkSync(path: string): void;
    chmodSync?(path: string, mode: number): void;
    rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
    renameSync(from: string, to: string): void;
  };
  os: {
    platform(): string;
    arch(): string;
    homedir(): string;
  };
  path: {
    join(...parts: string[]): string;
    dirname(path: string): string;
  };
  childProcess: {
    execFileSync(
      file: string,
      args: string[],
      options?: { encoding?: string; timeout?: number },
    ): string;
    spawn(
      file: string,
      args: string[],
      options: { cwd: string; env: Record<string, string | undefined> },
    ): {
      stdout: { on(event: string, handler: (...args: unknown[]) => void): void };
      stderr: { on(event: string, handler: (...args: unknown[]) => void): void };
      on(event: string, handler: (...args: unknown[]) => void): void;
      kill(): void;
    };
  };
  process: {
    env: Record<string, string | undefined>;
  };
}

export function nodeApi(): NodeApi | null {
  const require = getNodeRequire();
  if (!require) return null;
  try {
    return {
      fs: require("fs") as NodeApi["fs"],
      os: require("os") as NodeApi["os"],
      path: require("path") as NodeApi["path"],
      childProcess: require("child_process") as NodeApi["childProcess"],
      process: require("process") as NodeApi["process"],
    };
  } catch {
    return null;
  }
}

export function isMusl(fs: NodeApi["fs"]): boolean {
  try {
    return fs.existsSync("/etc/alpine-release");
  } catch {
    return false;
  }
}

/** ACP 运行时的公共父目录：优先 D:\.obplugin\runtime，没有 D 盘才用 ~/.obplugin\runtime */
function acpRuntimeBase(node: NodeApi): string {
  const legacy = node.path.join(node.os.homedir(), ".obplugin", "runtime");
  const root = runtimeRoot();
  if (!root) return legacy;
  const next = node.path.join(root, "runtime");
  // 旧版本装在用户目录，首次解析时整体搬一次（搬不动就继续用旧目录）
  migrateDirectoryOnce(legacy, next);
  return next;
}

export function claudeDir(node: NodeApi): string {
  return node.path.join(acpRuntimeBase(node), "claude-code", ACP_RUNTIME_VERSION);
}

export function dshRoot(node: NodeApi): string {
  return node.path.join(acpRuntimeBase(node), "deepseek-harness");
}

export function dshNodeDir(node: NodeApi): string {
  return node.path.join(dshRoot(node), "node");
}

export function dshBinJs(node: NodeApi): string {
  return node.path.join(
    dshRoot(node),
    "dsh",
    "node_modules",
    "@deepseek-ai",
    "dsh",
    "lib",
    "bin.js",
  );
}

export function fileExists(fs: NodeApi["fs"], filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

export function readText(fs: NodeApi["fs"], filePath: string): string | null {
  try {
    return new TextDecoder().decode(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

/** 在根目录及一级子目录中查找可执行文件 */
export function findExecutable(
  fs: NodeApi["fs"],
  path: NodeApi["path"],
  root: string,
  name: string,
): string | null {
  try {
    const direct = path.join(root, name);
    if (fs.existsSync(direct)) return direct;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(root, entry.name, name);
      if (fs.existsSync(nested)) return nested;
    }
  } catch {
    /* 目录不存在 */
  }
  return null;
}

/** 解压条目必须是普通相对路径：拒绝 .. / 绝对路径 / Windows 盘符与反斜杠 */
export function isSafeArchiveEntry(name: string): boolean {
  if (!name || name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) {
    return false;
  }
  return !name.split("/").includes("..");
}

export function extractArchive(
  node: NodeApi,
  archivePath: string,
  dest: string,
  format: "zip" | "tar.gz",
): void {
  // 优先用系统 tar（Windows 10+ / macOS / Linux 自带），避免大文件解压占内存
  try {
    node.childProcess.execFileSync("tar", ["-xf", archivePath, "-C", dest]);
    return;
  } catch {
    if (format === "tar.gz") throw new Error("无法解压 tar.gz：系统缺少 tar");
  }

  const entries = unzipSync(node.fs.readFileSync(archivePath));
  for (const [name, data] of Object.entries(entries)) {
    if (name.startsWith("__MACOSX/")) continue;
    // 条目名来自外部下载源：必须是 dest 内的相对路径，否则可写到 Vault 等任意位置（Zip Slip）
    if (!isSafeArchiveEntry(name)) {
      throw new Error(`压缩包包含不安全的路径，已中止解压：${name}`);
    }
    const target = node.path.join(dest, name);
    node.fs.mkdirSync(node.path.dirname(target), { recursive: true });
    node.fs.writeFileSync(target, data);
    if (!name.endsWith(".exe")) node.fs.chmodSync?.(target, 0o755);
  }
}

export function removeQuietly(node: NodeApi, filePath: string): void {
  try {
    if (node.fs.existsSync(filePath)) node.fs.unlinkSync(filePath);
  } catch {
    /* 清理失败不影响使用 */
  }
}
