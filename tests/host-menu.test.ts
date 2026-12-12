import { describe, expect, it, vi } from "vitest";
import { claimMenuItem, contributeFileMenuItem } from "../src/core/host/menu";
import type { HostScope } from "../src/core/host/scope";

/** 只记录 file-menu 回调的假作用域 */
function fakeScope(): { scope: HostScope; emit: (menu: unknown, file: unknown) => void } {
  const handlers: Array<(menu: never, file: never) => void> = [];
  const scope: HostScope = {
    disposed: false,
    onWorkspace: (_event, callback) => {
      handlers.push(callback as never);
    },
    onDom: () => undefined,
    interval: () => undefined,
    cleanup: () => undefined,
    dispose: () => undefined,
  };
  return {
    scope,
    emit: (menu, file) => {
      for (const handler of handlers) handler(menu as never, file as never);
    },
  };
}

/** 假菜单：只记下 addItem 的标题 */
function fakeMenu() {
  const titles: string[] = [];
  return {
    titles,
    menu: {
      addItem: (build: (item: unknown) => void) => {
        const item = {
          title: "",
          setTitle(title: string) {
            this.title = title;
            titles.push(title);
            return this;
          },
          setIcon() {
            return this;
          },
          onClick() {
            return this;
          },
        };
        build(item);
      },
    } as never,
  };
}

describe("claimMenuItem", () => {
  it("同一个菜单里同一个 id 只抢占一次", () => {
    const { menu } = fakeMenu();
    expect(claimMenuItem(menu, "any-to-md")).toBe(true);
    expect(claimMenuItem(menu, "any-to-md")).toBe(false);
  });

  it("不同贡献点互不影响", () => {
    const { menu } = fakeMenu();
    expect(claimMenuItem(menu, "any-to-md")).toBe(true);
    expect(claimMenuItem(menu, "wiki")).toBe(true);
  });

  it("新菜单重新开始", () => {
    const first = fakeMenu();
    const second = fakeMenu();
    expect(claimMenuItem(first.menu, "any-to-md")).toBe(true);
    expect(claimMenuItem(second.menu, "any-to-md")).toBe(true);
  });
});

describe("contributeFileMenuItem", () => {
  const contribution = {
    id: "any-to-md",
    title: "AnyToMd：转换为 Markdown",
    match: (file: unknown) => (file as { ok?: boolean }).ok === true,
    run: vi.fn(),
  };

  it("匹配的文件才挂菜单项", () => {
    const { scope, emit } = fakeScope();
    contributeFileMenuItem(scope, contribution);

    const skipped = fakeMenu();
    emit(skipped.menu, { ok: false });
    expect(skipped.titles).toEqual([]);

    const shown = fakeMenu();
    emit(shown.menu, { ok: true });
    expect(shown.titles).toEqual([contribution.title]);
  });

  it("同一份菜单被多个残留实例处理时只挂一条", () => {
    const { scope, emit } = fakeScope();
    // 模拟热重载后两个实例各自注册了一遍
    contributeFileMenuItem(scope, contribution);
    contributeFileMenuItem(scope, contribution);

    const { menu, titles } = fakeMenu();
    emit(menu, { ok: true });
    expect(titles).toEqual([contribution.title]);
  });

  it("点击菜单项时把文件回传给 run", () => {
    const { scope, emit } = fakeScope();
    const run = vi.fn();
    contributeFileMenuItem(scope, { ...contribution, run });

    const file = { ok: true };
    // 假菜单里 onClick 记录了回调，这里直接验证回调传参
    const clicked: Array<() => void> = [];
    const menu = {
      addItem: (build: (item: unknown) => void) => {
        const item = {
          setTitle() {
            return this;
          },
          setIcon() {
            return this;
          },
          onClick(callback: () => void) {
            clicked.push(callback);
            return this;
          },
        };
        build(item);
      },
    } as never;

    emit(menu, file);
    expect(clicked).toHaveLength(1);
    clicked[0]();
    expect(run).toHaveBeenCalledWith(file);
  });
});
