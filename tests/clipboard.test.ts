import { describe, expect, it } from "vitest";
import { pasteIntoTextarea, readClipboardText } from "../src/core/ui/clipboard";

/** 最小 textarea 替身：只实现粘贴逻辑会碰到的成员 */
function fakeArea(value = ""): HTMLTextAreaElement & { focused: boolean } {
  const area = {
    value,
    scrollTop: 120,
    selectionStart: value.length,
    selectionEnd: value.length,
    focused: false,
    focus(): void {
      area.focused = true;
    },
  };
  return area as unknown as HTMLTextAreaElement & { focused: boolean };
}

/** 最小 window 替身：只带 navigator.clipboard */
function fakeWindow(readText: () => Promise<string>): Window {
  return { navigator: { clipboard: { readText } } } as unknown as Window;
}

describe("剪贴板读取", () => {
  it("读到文本原样返回", async () => {
    const win = fakeWindow(async () => '{"a":1}');
    await expect(readClipboardText(win)).resolves.toBe('{"a":1}');
  });

  it("没有 clipboard API 时返回 null（与空剪贴板区分）", async () => {
    await expect(readClipboardText({ navigator: {} } as unknown as Window)).resolves.toBeNull();
  });

  it("权限被拒 / 抛错时返回 null，不把异常抛给弹窗", async () => {
    const win = fakeWindow(async () => {
      throw new Error("NotAllowedError");
    });
    await expect(readClipboardText(win)).resolves.toBeNull();
  });
});

describe("粘贴到文本框", () => {
  it("整段替换并回到顶部", () => {
    const area = fakeArea("旧 JSON");
    expect(pasteIntoTextarea(area, '{"x":"#fff"}')).toBe(true);
    expect(area.value).toBe('{"x":"#fff"}');
    expect(area.scrollTop).toBe(0);
    expect(area.selectionStart).toBe(0);
    expect(area.selectionEnd).toBe(0);
    expect(area.focused).toBe(true);
  });

  it("剪贴板是空白时不动原内容", () => {
    const area = fakeArea("保留我");
    expect(pasteIntoTextarea(area, "   \n ")).toBe(false);
    expect(area.value).toBe("保留我");
  });
});
