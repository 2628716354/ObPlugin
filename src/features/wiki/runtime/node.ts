/**
 * ACP 运行时的 Node 抽象与文件助手。
 *
 * 只在这里集中 Node 类型与 fs 操作，便于桌端/移动端点守卫，也让上层
 * detect / install / launch 不直接接触具体 Node API。
 */
import { nodeApi, type NodeApi } from "../../../core/node-api";
export { extractArchive } from "../../../core/archive";
export { isSafeArchiveEntry } from "../../../core/paths";
import { migrateDirectoryOnce, runtimeRoot } from "../../../core/runtime-root";
import { ACP_RUNTIME_VERSION } from "./agent";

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

export function removeQuietly(node: NodeApi, filePath: string): void {
  try {
    if (node.fs.existsSync(filePath)) node.fs.unlinkSync(filePath);
  } catch {
    /* 清理失败不影响使用 */
  }
}
