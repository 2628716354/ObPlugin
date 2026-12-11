import { describe, expect, it } from "vitest";
import {
  applyGeometry,
  captureGeometry,
  chooseTargetWindow,
  chooseWindowShowingVault,
  entryMatchesPath,
  findVaultId,
  geometryActions,
  hasVisibleRootWindow,
  isRootWindow,
  normalizeVaultPath,
} from "../src/features/vault-switch/core";
import type { BrowserWindowLike, VaultList, WindowRect } from "../src/features/vault-switch/types";
import { MAIN_CODE } from "../src/features/vault-switch/main-bridge";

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

  it("chooseWindowShowingVault 跳过自身并命中目标", () => {
    const self = makeWindow({ id: 1 });
    const target = makeWindow({ id: 2 });
    const hit = chooseWindowShowingVault(
      [self, target],
      self.webContents.id,
      (w) => w.id === 2,
    );
    expect(hit?.id).toBe(2);
  });

  it("chooseTargetWindow 优先新窗口，其次已显示窗口", () => {
    const self = makeWindow({ id: 1 });
    const existing = makeWindow({ id: 2 });
    const fresh = makeWindow({ id: 3 });
    const before = new Set([1, 2]);

    expect(chooseTargetWindow(before, [self, existing, fresh], existing, self.id)).toEqual({
      window: fresh,
      fresh: true,
    });
    expect(chooseTargetWindow(before, [self, existing], existing, self.id)).toEqual({
      window: existing,
      fresh: false,
    });
  });

  it("找不到目标窗口时返回 null", () => {
    const self = makeWindow({ id: 1 });
    const before = new Set([1]);
    const sameSelf = chooseTargetWindow(before, [self], self, self.id);
    expect(sameSelf).toBeNull();
  });
});

describe("几何接管", () => {
  it("最大化/全屏时用还原态矩形", () => {
    const bounds = { x: 10, y: 20, width: 1024, height: 768 };
    const normal = { x: 30, y: 40, width: 800, height: 600 };
    const win = makeWindow({
      id: 1,
      isMaximized: () => true,
      getBounds: () => bounds,
      getNormalBounds: () => normal,
    });
    expect(captureGeometry(win)).toEqual({
      maximized: true,
      fullscreen: false,
      rect: normal,
    });
  });

  it("普通状态用当前 bounds", () => {
    const bounds = { x: 5, y: 5, width: 640, height: 480 };
    const win = makeWindow({ id: 1, getBounds: () => bounds });
    expect(captureGeometry(win).rect).toEqual(bounds);
    expect(captureGeometry(win).rect).not.toBe(bounds); // 复制，不共享引用
  });

  it("最大化状态最后才 maximize，全屏最后才 setFullScreen", () => {
    const actions = geometryActions({
      maximized: true,
      fullscreen: false,
      rect: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(actions.map((a) => a.kind)).toEqual([
      "unmaximize",
      "setFullScreen",
      "setBounds",
      "maximize",
    ]);

    const full = geometryActions({
      maximized: false,
      fullscreen: true,
      rect: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(full[full.length - 1]).toMatchObject({ kind: "setFullScreen", flag: true });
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

describe("主进程定位桥代码守卫", () => {
  it("保留多源定位所需的全部能力（字符串代码 tsc 检查不到，需守住）", () => {
    // 主进程代码是字符串，删掉任一能力都会让定位回退到不可靠的单一来源
    expect(MAIN_CODE).toContain("register:");
    expect(MAIN_CODE).toContain("byPath:");
    expect(MAIN_CODE).toContain("vaultsJson:");
    expect(MAIN_CODE).toContain("findShowingById:");
    expect(MAIN_CODE).toContain("pathForWc:");
    // 主进程 vm 里没有裸 require，必须走 process.mainModule.require（否则 helper 恒为 null）
    expect(MAIN_CODE).toContain("process.mainModule.require.bind(process.mainModule)");
    expect(MAIN_CODE).toContain('req("electron")');
    expect(MAIN_CODE).toContain('ipcMain.listeners("vault")');
    expect(MAIN_CODE).toContain('ipcMain.listeners("vault-list")');
    // 按 vault id 定位（不是路径字符串），这是重启后能正确切的关键
    expect(MAIN_CODE).toContain("w.vaultId && w.vaultId === vaultId");
    // 校验窗口存活，避免自维护表残留失效 id
    expect(MAIN_CODE).toContain("!w.isDestroyed()");
    // listener 数量只要求「至少 1 个」，不能退回 ===1（版本差异会永久失效）
    expect(MAIN_CODE).toContain("vaultListeners.length < 1");
    expect(MAIN_CODE).not.toContain("vaultListeners.length !== 1");
  });
});
