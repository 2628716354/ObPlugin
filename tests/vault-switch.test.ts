import { describe, expect, it, vi } from "vitest";
import {
  VaultWindowRegistry,
  applyGeometry,
  bringToFront,
  captureGeometry,
  entryMatchesPath,
  findVaultId,
  hasVisibleRootWindow,
  hiddenRootWindowIds,
  isRootWindow,
  moveVaultLast,
  normalizeVaultPath,
  orderVaultsForPicker,
  planGeometry,
  rectsEqual,
} from "../src/features/vault-switch/core";
import { CHANNEL_NAME, openChannel, parseMessage } from "../src/features/vault-switch/channel";
import type { BrowserWindowLike, VaultList, WindowRect } from "../src/features/vault-switch/types";

function makeWindow(overrides: Partial<BrowserWindowLike> & { id: number }): BrowserWindowLike {
  const rect: WindowRect = { x: 0, y: 0, width: 800, height: 600 };
  return {
    webContents: { id: overrides.id * 100 },
    isDestroyed: () => false,
    isVisible: () => true,
    isMaximized: () => false,
    isFullScreen: () => false,
    getBounds: () => ({ ...rect }),
    getNormalBounds: () => ({ ...rect }),
    setBounds: () => undefined,
    maximize: () => undefined,
    unmaximize: () => undefined,
    setFullScreen: () => undefined,
    show: () => undefined,
    hide: () => undefined,
    focus: () => undefined,
    getParentWindow: () => null,
    ...overrides,
  } as BrowserWindowLike;
}

describe("normalizeVaultPath", () => {
  it("统一斜杠、去尾斜杠并忽略大小写", () => {
    expect(normalizeVaultPath("D:\\Notes\\Wiki\\")).toBe("d:/notes/wiki");
    expect(normalizeVaultPath("/home/me/wiki///")).toBe("/home/me/wiki");
  });

  it("匹配同一仓库的两种写法", () => {
    const list: VaultList = { abc: { id: "abc", path: "D:\\Notes\\Wiki" } };
    expect(findVaultId(list, "d:/notes/wiki/")).toBe("abc");
    expect(entryMatchesPath(list.abc, "D:/Notes/Wiki")).toBe(true);
  });

  it("路径不同返回 null", () => {
    const list: VaultList = { abc: { id: "abc", path: "D:\\Notes\\Wiki" } };
    expect(findVaultId(list, "D:\\Other")).toBeNull();
  });
});

describe("窗口判定", () => {
  it("排除自己、子窗口与已销毁窗口", () => {
    const parent = makeWindow({ id: 1 });
    const child = makeWindow({ id: 2, getParentWindow: () => parent });
    const dead = makeWindow({ id: 3, isDestroyed: () => true });

    expect(isRootWindow(parent, 999)).toBe(true);
    expect(isRootWindow(child, 999)).toBe(false);
    expect(isRootWindow(dead, 999)).toBe(false);
    expect(isRootWindow(parent, parent.webContents.id)).toBe(false);
  });
});

describe("窗口 → 仓库 登记表（隐藏窗口能被找回的关键）", () => {
  it("记录后能按路径找回，排除自己", () => {
    const reg = new VaultWindowRegistry();
    reg.record(1, "D:\\Notes\\A");
    reg.record(2, "D:\\Notes\\B");
    expect(reg.find("d:/notes/b", 1)?.windowId).toBe(2);
    expect(reg.find("D:\\Notes\\A", 1)).toBeNull(); // 自己不算
    expect(reg.find("D:\\Notes\\C", 1)).toBeNull();
  });

  it("同路径多窗口时跳过已销毁的那个", () => {
    const reg = new VaultWindowRegistry();
    reg.record(5, "D:\\Notes\\A");
    reg.record(7, "D:\\Notes\\A");
    const alive = (id: number): boolean => id === 7;
    expect(reg.find("D:\\Notes\\A", 1, alive)?.windowId).toBe(7);
    expect(reg.find("D:\\Notes\\A", 1, () => false)).toBeNull();
  });

  it("bye 之后不再返回该窗口", () => {
    const reg = new VaultWindowRegistry();
    reg.record(3, "D:\\Notes\\A");
    reg.forget(3);
    expect(reg.find("D:\\Notes\\A", 1)).toBeNull();
    expect(reg.size()).toBe(0);
  });

  it("空路径不参与匹配（避免误认所有未知窗口）", () => {
    const reg = new VaultWindowRegistry();
    reg.record(4, "");
    expect(reg.find("", 1)).toBeNull();
  });
});

describe("hiddenRootWindowIds（登记表失灵时的兜底）", () => {
  it("只返回隐藏着的根窗口，排除自己与已销毁窗口", () => {
    const self = makeWindow({ id: 1 });
    const hidden = makeWindow({ id: 2, isVisible: () => false });
    const shown = makeWindow({ id: 3 });
    const dead = makeWindow({ id: 4, isDestroyed: () => true, isVisible: () => false });

    expect(hiddenRootWindowIds([self, hidden, shown, dead], self.id)).toEqual([2]);
  });

  it("后台有多个隐藏窗口时全部返回，调用方据此避免瞎猜", () => {
    const self = makeWindow({ id: 1 });
    const a = makeWindow({ id: 2, isVisible: () => false });
    const b = makeWindow({ id: 3, isVisible: () => false });
    expect(hiddenRootWindowIds([self, a, b], self.id)).toHaveLength(2);
  });
});

describe("bringToFront", () => {
  it("show → 最小化时 restore → focus", () => {
    const calls: string[] = [];
    const win = makeWindow({
      id: 1,
      isMinimized: () => true,
      show: () => calls.push("show"),
      restore: () => calls.push("restore"),
      focus: () => calls.push("focus"),
    });
    bringToFront(win);
    expect(calls).toEqual(["show", "restore", "focus"]);
  });

  it("全屏窗口不 focus，避免打断全屏过渡", () => {
    const calls: string[] = [];
    const win = makeWindow({
      id: 1,
      isFullScreen: () => true,
      show: () => calls.push("show"),
      focus: () => calls.push("focus"),
    });
    bringToFront(win);
    expect(calls).toEqual(["show"]);
  });

  it("show 抛错也不影响后续步骤", () => {
    const calls: string[] = [];
    const win = makeWindow({
      id: 1,
      show: () => {
        throw new Error("boom");
      },
      focus: () => calls.push("focus"),
    });
    expect(() => bringToFront(win)).not.toThrow();
    expect(calls).toContain("focus");
  });
});

describe("几何接管", () => {
  const normal = { x: 30, y: 40, width: 800, height: 600 };
  const maxed = { x: -7, y: -7, width: 1722, height: 1034 };

  it("最大化/全屏时 rect 用还原态，view 记录实际显示矩形", () => {
    const win = makeWindow({
      id: 1,
      isMaximized: () => true,
      getBounds: () => maxed,
      getNormalBounds: () => normal,
    });
    const geom = captureGeometry(win);
    expect(geom.maximized).toBe(true);
    expect(geom.rect).toEqual(normal); // 套给目标窗口用
    expect(geom.view).toEqual(maxed); // 判断「看起来是否一致」用
  });

  it("普通状态用当前 bounds", () => {
    const bounds = { x: 5, y: 5, width: 640, height: 480 };
    const win = makeWindow({ id: 1, getBounds: () => bounds });
    expect(captureGeometry(win).rect).toEqual(bounds);
    expect(captureGeometry(win).rect).not.toBe(bounds); // 复制，不共享引用
  });

  it("两个窗口都最大化且位置一致 → 不做任何动作（切换不闪烁的关键）", () => {
    // 两份还原态矩形不同（各记各的），但屏幕上都是同一个最大化窗口
    const current = { maximized: true, fullscreen: false, rect: normal, view: maxed };
    const target = { maximized: true, fullscreen: false, rect: { x: 0, y: 0, width: 1200, height: 900 }, view: maxed };
    expect(planGeometry(current, target)).toEqual([]);
  });

  it("两个窗口都全屏也不做动作", () => {
    const current = { maximized: false, fullscreen: true, rect: normal, view: maxed };
    expect(planGeometry(current, { ...current })).toEqual([]);
  });

  it("位置不同才搬：普通态只 setBounds，不折腾最大化", () => {
    const current = { maximized: false, fullscreen: false, rect: normal, view: normal };
    const target = { maximized: false, fullscreen: false, rect: { x: 500, y: 600, width: 1200, height: 900 }, view: { x: 500, y: 600, width: 1200, height: 900 } };
    expect(planGeometry(current, target)).toEqual([
      { kind: "setBounds", rect: { x: 500, y: 600, width: 1200, height: 900 } },
    ]);
  });

  it("目标最大化而当前不是：先摆还原态再 maximize", () => {
    const current = { maximized: false, fullscreen: false, rect: normal, view: normal };
    const wanted = { x: 500, y: 300, width: 1200, height: 900 };
    const target = { maximized: true, fullscreen: false, rect: wanted, view: maxed };
    expect(planGeometry(current, target)).toEqual([
      { kind: "setBounds", rect: wanted },
      { kind: "maximize" },
    ]);
  });

  it("还原态矩形已一致时不再无谓 setBounds", () => {
    const current = { maximized: false, fullscreen: false, rect: normal, view: normal };
    const target = { maximized: true, fullscreen: false, rect: normal, view: maxed };
    expect(planGeometry(current, target).map((a) => a.kind)).toEqual(["maximize"]);
  });

  it("目标全屏：最后才 setFullScreen（设置全屏会覆盖 bounds）", () => {
    const current = { maximized: false, fullscreen: false, rect: normal, view: normal };
    const target = { maximized: false, fullscreen: true, rect: normal, view: maxed };
    const actions = planGeometry(current, target);
    expect(actions[actions.length - 1]).toMatchObject({ kind: "setFullScreen", flag: true });
  });

  it("当前最大化、目标普通：先 unmaximize 再 setBounds", () => {
    const current = { maximized: true, fullscreen: false, rect: normal, view: maxed };
    const target = { maximized: false, fullscreen: false, rect: { x: 100, y: 100, width: 900, height: 700 }, view: { x: 100, y: 100, width: 900, height: 700 } };
    expect(planGeometry(current, target).map((a) => a.kind)).toEqual(["unmaximize", "setBounds"]);
  });

  it("rectsEqual 容忍 2px 内的 DPI 取整误差", () => {
    const a = { x: 0, y: 0, width: 100, height: 100 };
    expect(rectsEqual(a, { x: 2, y: -2, width: 102, height: 98 })).toBe(true);
    expect(rectsEqual(a, { x: 5, y: 0, width: 100, height: 100 })).toBe(false);
  });

  it("applyGeometry 在单步抛错时继续后续动作", () => {
    const calls: string[] = [];
    const win = makeWindow({
      id: 1,
      isMaximized: () => false,
      setBounds: () => calls.push("setBounds"),
      maximize: () => calls.push("maximize"),
      setFullScreen: () => {
        calls.push("setFullScreen");
        throw new Error("boom");
      },
    });
    expect(() =>
      applyGeometry(win, [
        { kind: "unmaximize" },
        { kind: "setFullScreen", flag: false },
        { kind: "setBounds", rect: { x: 0, y: 0, width: 1, height: 1 } },
        { kind: "maximize" },
      ]),
    ).not.toThrow();
    expect(calls).toContain("setBounds");
    expect(calls).toContain("maximize");
  });
});

describe("hasVisibleRootWindow（无可见窗口兜底）", () => {
  it("全部隐藏时返回 false —— 触发回滚，避免所有窗口消失", () => {
    const a = makeWindow({ id: 1, isVisible: () => false });
    const b = makeWindow({ id: 2, isVisible: () => false });
    expect(hasVisibleRootWindow([a, b])).toBe(false);
  });

  it("至少一个可见根窗口时返回 true", () => {
    const hidden = makeWindow({ id: 1, isVisible: () => false });
    const shown = makeWindow({ id: 2, isVisible: () => true });
    expect(hasVisibleRootWindow([hidden, shown])).toBe(true);
  });

  it("子窗口 / 已销毁窗口不算可见根窗口", () => {
    const parent = makeWindow({ id: 1, isVisible: () => true });
    const child = makeWindow({ id: 2, isVisible: () => true, getParentWindow: () => parent });
    expect(hasVisibleRootWindow([child])).toBe(false);
    expect(hasVisibleRootWindow([child], new Set([2]))).toBe(false);
  });
});

describe("仓库列表顺序（原生切换弹窗「目标在前」）", () => {
  const list: VaultList = {
    a: { id: "a", path: "D:\\Notes\\obsidian", ts: 100 },
    b: { id: "b", path: "D:\\Notes\\obsidian\\AWiki", ts: 90 },
  };

  it("把当前仓库挪到最后，其它保持原顺序", () => {
    const moved = moveVaultLast(list, "d:/notes/obsidian");
    expect(Object.keys(moved)).toEqual(["b", "a"]);
    expect(moved.a.path).toBe("D:\\Notes\\obsidian"); // 内容不丢
  });

  it("当前仓库 ts 降到 0，兼容按上次打开时间排序的版本", () => {
    const moved = moveVaultLast(list, "D:\\Notes\\obsidian\\awiki");
    expect(Object.keys(moved)).toEqual(["a", "b"]);
    expect(moved.b.ts).toBe(0);
    expect(moved.a.ts).toBe(100); // 其它仓库的 ts 不动
  });

  it("只有不匹配 / 单仓库 / 空路径时原样返回（不做无意义改动）", () => {
    expect(moveVaultLast(list, "D:\\Other")).toBe(list);
    expect(moveVaultLast({ a: list.a }, "D:\\Notes\\obsidian")).toEqual({ a: list.a });
    expect(moveVaultLast(list, "")).toBe(list);
  });

  it("嵌套路径不会被误判成本仓库（awiki 在 obsidian 目录里）", () => {
    const moved = moveVaultLast(list, "D:\\Notes\\obsidian");
    expect(moved.b.ts).toBe(90); // AWiki 仍是普通仓库，没被当成当前仓库压到最后
  });
});

describe("选择弹窗排序", () => {
  const entries = [
    { id: "a", path: "D:\\A" },
    { id: "b", path: "D:\\B" },
    { id: "c", path: "D:\\C" },
  ];

  it("上次切换过的目标排首项", () => {
    const ordered = orderVaultsForPicker(entries, "d:/c", () => false);
    expect(ordered.map((v) => v.path)).toEqual(["D:\\C", "D:\\A", "D:\\B"]);
  });

  it("其次已有后台窗口的（能原地秒切），其余保持原顺序", () => {
    const ordered = orderVaultsForPicker(entries, "", (path) => path === "d:/b");
    expect(ordered.map((v) => v.path)).toEqual(["D:\\B", "D:\\A", "D:\\C"]);
  });

  it("原数组不被修改", () => {
    const copy = [...entries];
    orderVaultsForPicker(entries, "d:/c", () => false);
    expect(entries).toEqual(copy);
  });
});

describe("窗口间通道消息", () => {
  it("通道名固定，各窗口据此会合", () => {
    expect(CHANNEL_NAME).toBe("obplugin-vault-switch");
  });

  it("hello / here 必须带 path 与 windowId", () => {
    expect(parseMessage({ t: "hello", path: "D:\\A", windowId: 3 })).toEqual({
      t: "hello",
      path: "D:\\A",
      windowId: 3,
    });
    expect(parseMessage({ t: "hello", path: "D:\\A" })).toBeNull();
    expect(parseMessage({ t: "here", nonce: "n", path: "D:\\A", windowId: 3 })).toMatchObject({
      t: "here",
      nonce: "n",
    });
    expect(parseMessage({ t: "here", nonce: "n", windowId: 3 })).toBeNull();
  });

  it("take 的 geometry 可以是 null，但形状不对就整条丢弃", () => {
    const geometry = { maximized: false, fullscreen: false, rect: { x: 1, y: 2, width: 3, height: 4 } };
    expect(parseMessage({ t: "take", nonce: "n", path: "D:\\A", geometry })).toEqual({
      t: "take",
      nonce: "n",
      path: "D:\\A",
      geometry,
    });
    expect(parseMessage({ t: "take", nonce: "n", path: "D:\\A", geometry: null })).toMatchObject({
      geometry: null,
    });
    // 脏数据（rect 缺字段）不能透过校验去改窗口状态
    expect(
      parseMessage({ t: "take", nonce: "n", path: "D:\\A", geometry: { maximized: false, rect: {} } }),
    ).toBeNull();
  });

  it("who / taken / close-all / bye 的基本校验", () => {
    expect(parseMessage({ t: "who", nonce: "abc" })).toEqual({ t: "who", nonce: "abc" });
    expect(parseMessage({ t: "who" })).toBeNull();
    expect(parseMessage({ t: "taken", nonce: "abc", ok: false })).toEqual({
      t: "taken",
      nonce: "abc",
      ok: false,
    });
    expect(parseMessage({ t: "close-all", from: 2 })).toEqual({ t: "close-all", from: 2 });
    expect(parseMessage({ t: "bye", windowId: 9 })).toEqual({ t: "bye", windowId: 9 });
    expect(parseMessage({ t: "nope" })).toBeNull();
    expect(parseMessage("hello")).toBeNull();
    expect(parseMessage(null)).toBeNull();
  });

  it("openChannel 在 BroadcastChannel 不可用时返回 null（移动端 / 老版本）", () => {
    const original = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    try {
      expect(openChannel()).toBeNull();
    } finally {
      (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = original;
    }
  });

  it("openChannel 用给定通道名建立通道，工厂抛错时静默返回 null", () => {
    const postMessage = vi.fn();
    const channel = openChannel((_name) => ({
      onmessage: null,
      postMessage,
      close: () => undefined,
    }));
    expect(channel).not.toBeNull();
    channel?.postMessage({ t: "ping" });
    expect(postMessage).toHaveBeenCalledWith({ t: "ping" });

    expect(
      openChannel(() => {
        throw new Error("no channel");
      }),
    ).toBeNull();
  });
});
