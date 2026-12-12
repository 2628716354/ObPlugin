import { describe, expect, it, vi } from "vitest";
import { FeatureScope } from "../src/core/host/scope";

/** 假工作区：只实现 scope 用到的 on / offref */
function fakeWorkspace() {
  const offref = vi.fn();
  const on = vi.fn(() => ({ id: Math.random() }));
  return { workspace: { on, offref } as never, on, offref };
}

describe("FeatureScope", () => {
  it("工作区事件在 dispose 后被 offref", () => {
    const { workspace, on, offref } = fakeWorkspace();
    const scope = new FeatureScope(workspace);
    const callback = vi.fn();

    scope.onWorkspace("css-change", callback);
    expect(on).toHaveBeenCalledTimes(1);
    // 事件本身由 workspace 转发，这里只验证登记与撤销
    expect(offref).not.toHaveBeenCalled();

    scope.dispose();
    expect(offref).toHaveBeenCalledTimes(1);
  });

  it("DOM 监听在 dispose 后摘掉", () => {
    const { workspace } = fakeWorkspace();
    const scope = new FeatureScope(workspace);
    const target = new EventTarget();
    const callback = vi.fn();

    scope.onDom(target, "click", callback);
    target.dispatchEvent(new Event("click"));
    expect(callback).toHaveBeenCalledTimes(1);

    scope.dispose();
    target.dispatchEvent(new Event("click"));
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("定时器在 dispose 后停止", () => {
    vi.useFakeTimers();
    try {
      const { workspace } = fakeWorkspace();
      const scope = new FeatureScope(workspace);
      const callback = vi.fn();

      scope.interval(100, callback);
      vi.advanceTimersByTime(300);
      expect(callback).toHaveBeenCalledTimes(3);

      scope.dispose();
      vi.advanceTimersByTime(300);
      expect(callback).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("dispose 后再登记会立即清理，不会泄漏", () => {
    const { workspace } = fakeWorkspace();
    const scope = new FeatureScope(workspace);
    scope.dispose();

    const cleanup = vi.fn();
    scope.cleanup(cleanup);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(scope.disposed).toBe(true);
  });

  it("dispose 可重复调用，清理各执行一次", () => {
    const { workspace } = fakeWorkspace();
    const scope = new FeatureScope(workspace);
    const cleanup = vi.fn();

    scope.cleanup(cleanup);
    scope.dispose();
    scope.dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("清理按登记逆序执行，单个失败不影响其余", () => {
    const { workspace } = fakeWorkspace();
    const scope = new FeatureScope(workspace);
    const order: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    scope.cleanup(() => order.push("first"));
    scope.cleanup(() => {
      throw new Error("boom");
    });
    scope.cleanup(() => order.push("last"));

    scope.dispose();
    expect(order).toEqual(["last", "first"]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
