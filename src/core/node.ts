/**
 * 桌面端 Node 能力守卫。
 *
 * Obsidian 只在桌面端把 Node 的 require 注入到全局，移动端没有。
 * 所有 fs / child_process / electron 访问都必须先经这里拿 require，
 * 拿不到时由调用方抛「仅桌面端支持」的明确错误。
 */
export type NodeRequire = (id: string) => any;

/** 需要 `resolve` / `cache` 的 require（原生模块加载与清缓存时用） */
export type NodeRequireWithCache = NodeRequire & {
  resolve(id: string): string;
  cache: Record<string, unknown>;
};

export function getNodeRequire(): NodeRequire | null {
  const globalObject = globalThis as unknown as { require?: NodeRequire };
  return typeof globalObject.require === "function" ? globalObject.require : null;
}
