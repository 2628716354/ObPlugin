/**
 * 测试环境补丁：部分源码用 `window.setTimeout`（如版本检查的超时保护），
 * Node 环境没有 window，这里指向 globalThis。
 */
const globalObject = globalThis as typeof globalThis & { window?: typeof globalThis };
if (typeof globalObject.window === "undefined") {
  globalObject.window = globalThis;
}
