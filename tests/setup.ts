/**
 * 测试环境补丁：部分源码用 `window.setTimeout`（如版本检查的超时保护），
 * Node 环境没有 window，这里指向 globalThis。
 */
const globalObject = globalThis as unknown as { window?: unknown };
if (typeof globalObject.window === "undefined") {
  globalObject.window = globalThis;
}

// 样式设置复刻自上游，其 lang 探测会读 window.localStorage（Node 下没有）
const storageHost = globalThis as unknown as { localStorage?: Storage };
if (typeof storageHost.localStorage === "undefined") {
  storageHost.localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    length: 0,
  } as unknown as Storage;
}
