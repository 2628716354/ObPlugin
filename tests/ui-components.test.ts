import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inputControl,
  selectControl,
  settingRow,
  switchControl,
  switchRow,
  textareaControl,
} from "../src/core/settings/setting-row";
import { addDownloadButton, downloadText } from "../src/core/ui/download";
import { createIconButton } from "../src/core/ui/icon-button";
import { addActionButton, addConfirmButtons } from "../src/core/ui/modal-actions";

interface FakeEvent {
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

type Listener = (event: FakeEvent) => void;

/** 最小元素替身：只实现按钮组件与下载组件会碰到的成员 */
class FakeElement {
  className = "";
  textContent = "";
  type = "";
  disabled = false;
  href = "";
  download = "";
  clicked = false;
  readonly children: FakeElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Listener[]>();
  readonly classList = {
    add: (name: string): void => {
      const parts = this.className.split(/\s+/).filter(Boolean);
      if (!parts.includes(name)) parts.push(name);
      this.className = parts.join(" ");
    },
    contains: (name: string): boolean => this.className.split(/\s+/).includes(name),
  };

  constructor(
    readonly tagName: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  click(): void {
    this.clicked = true;
    fire(this, "click");
  }
}

class FakeDocument {
  readonly children: FakeElement[] = [];
  readonly created: FakeElement[] = [];
  readonly listeners = new Map<string, Listener[]>();
  defaultView?: { setTimeout: (fn: () => void, ms?: number) => number };

  addEventListener(type: string, handler: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag.toUpperCase(), this);
    this.created.push(el);
    return el;
  }
}

function fire(el: FakeElement | HTMLElement, type: string): FakeEvent {
  const fake = el as unknown as FakeElement;
  const event: FakeEvent = {
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
  };
  for (const handler of fake.listeners.get(type) ?? []) handler(event);
  return event;
}

function doc(): Document {
  return new FakeDocument() as unknown as Document;
}

function node<T extends HTMLElement>(el: FakeElement): T {
  return el as unknown as T;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("设置卡片模板控件", () => {
  it("inputControl 输出类型、范围与转义后的占位符", () => {
    const html = inputControl({
      model: "anyToMdAiThreshold",
      change: "persistAnyToMd",
      type: "number",
      min: 1,
      max: 10,
      step: "0.5",
      placeholder: 'a"b',
    });
    expect(html).toContain('type="number"');
    expect(html).toContain('min="1"');
    expect(html).toContain('max="10"');
    expect(html).toContain('step="0.5"');
    expect(html).toContain('placeholder="a&quot;b"');
    expect(html).toContain('x-model="anyToMdAiThreshold"');
    expect(html).toContain('x-on:change="persistAnyToMd"');
    expect(html).toContain('class="obplugin-input"');
  });

  it("selectControl 转义选项值并保留文案顺序", () => {
    const html = selectControl({
      model: "cleanImagesDeleteOption",
      change: "persistCleanImages",
      options: [
        ["obsidian-trash", "Obsidian 回收站"],
        ["b&c", "<删除>"],
      ],
    });
    expect(html).toContain('class="dropdown"');
    expect(html).toContain('<option value="obsidian-trash">Obsidian 回收站</option>');
    expect(html).toContain('<option value="b&amp;c">&lt;删除&gt;</option>');
    expect(html.indexOf("obsidian-trash")).toBeLessThan(html.indexOf("b&amp;c"));
  });

  it("textareaControl 支持默认 / 指定行数与占位符", () => {
    expect(textareaControl({ model: "m", change: "p" })).toContain('rows="3"');
    const custom = textareaControl({
      model: "m",
      change: "p",
      rows: 5,
      placeholder: "第一行\n第二行",
    });
    expect(custom).toContain('rows="5"');
    expect(custom).toContain('placeholder="第一行\n第二行"');
    expect(custom).toContain('class="obplugin-textarea"');
  });

  it("switchControl 仅在传 tip 时输出 data-tip（不写 aria-label / title）", () => {
    const withTip = switchControl({ model: "e", change: "p", tip: "启用 ACP" });
    expect(withTip).toContain('data-tip="启用 ACP"');
    expect(withTip).toContain('type="checkbox"');
    expect(withTip).not.toContain("aria-label");
    expect(withTip).not.toContain("title=");

    const plain = switchControl({ model: "e", change: "p" });
    expect(plain).toContain('class="obplugin-switch"');
    expect(plain).not.toContain("data-tip");
  });

  it("switchRow 生成横向字段行并保留多行编号提示", () => {
    const html = switchRow({
      title: "启用表格增强",
      tip: ["第一条", "第二条"],
      model: "tablePlusEnabled",
      change: "persistTablePlus",
    });
    expect(html).toContain("obplugin-field--row");
    expect(html).toContain('data-tip="1. 第一条\n2. 第二条"');
    expect(html).toContain("启用表格增强");
    expect(html).toContain('x-model="tablePlusEnabled"');
  });

  it("settingRow 支持 inline 与补充说明", () => {
    const html = settingRow({
      title: "标题",
      inline: true,
      control: "<span></span>",
      note: "说明文字",
    });
    expect(html).toContain("obplugin-field obplugin-field--row");
    expect(html).toContain("obplugin-card-desc");
    expect(html).toContain("说明文字");
  });
});

describe("图标按钮组件", () => {
  it("创建标准按钮：type=button、基础类、危险标记、隐藏读屏文案与共享提示", () => {
    const d = new FakeDocument();
    const parent = d.createElement("div");
    const calls: string[] = [];
    const button = createIconButton(node(parent), {
      icon: "copy",
      tooltip: ["第一行", "第二行"],
      cls: "extra",
      danger: true,
      preventDefault: true,
      stopPropagation: true,
      onClick: () => calls.push("clicked"),
    });

    expect(parent.children).toContain(button);
    expect(button.type).toBe("button");
    expect(button.className).toBe("obplugin-icon-btn extra is-danger");
    const sr = (button as unknown as FakeElement).children.find(
      (child) => child.className === "obplugin-sr-only",
    );
    expect(sr?.textContent).toBe("第一行；第二行");
    // 走共享 data-obplugin-tip 委托，不叠原生 title / aria-label
    expect(button.getAttribute("data-obplugin-tip")).toBe("1");
    expect(button.getAttribute("title")).toBeNull();
    expect(button.getAttribute("aria-label")).toBeNull();

    const event = fire(button, "click");
    expect(event.defaultPrevented).toBe(true);
    expect(event.propagationStopped).toBe(true);
    expect(calls).toEqual(["clicked"]);
  });

  it("显式 label 覆盖读屏文案；attach=false 时不挂载；disabled 生效", () => {
    const d = new FakeDocument();
    const parent = d.createElement("div");
    const button = createIconButton(node(parent), {
      icon: "archive",
      tooltip: "总结并归档会话",
      label: "归档",
      baseClass: "clickable-icon",
      cls: "custom",
      disabled: true,
      attach: false,
    });
    expect(parent.children).toEqual([]);
    expect(button.className).toBe("clickable-icon custom");
    expect(button.disabled).toBe(true);
    expect(button.children[0]?.textContent).toBe("归档");
  });
});

describe("弹窗操作按钮", () => {
  it("addActionButton 统一 type/类名并绑定点击", () => {
    const d = new FakeDocument();
    const parent = d.createElement("div");
    let clicked = 0;
    const button = addActionButton(node(parent), {
      text: "拒绝",
      cls: "mod-warning",
      onClick: () => {
        clicked += 1;
      },
    });
    expect(button.type).toBe("button");
    expect(button.className).toBe("mod-warning");
    expect(button.textContent).toBe("拒绝");
    fire(button, "click");
    expect(clicked).toBe(1);
  });

  it("addConfirmButtons 默认先取消后主操作，主按钮带 mod-cta", () => {
    const d = new FakeDocument();
    const parent = d.createElement("div");
    const events: string[] = [];
    const { cancel, confirm } = addConfirmButtons(node(parent), {
      confirmText: "保存",
      confirmClass: undefined,
      onConfirm: () => events.push("confirm"),
      onCancel: () => events.push("cancel"),
    });
    expect(parent.children).toEqual([cancel, confirm]);
    expect(cancel?.className).toBe("");
    expect(confirm.className).toBe("mod-cta");
    if (cancel) fire(cancel, "click");
    fire(confirm, "click");
    expect(events).toEqual(["cancel", "confirm"]);
  });

  it("支持自定义类名与省略取消按钮", () => {
    const d = new FakeDocument();
    const parent = d.createElement("div");
    const { cancel, confirm } = addConfirmButtons(node(parent), {
      confirmText: "删除",
      confirmClass: "obplugin-btn mod-warning",
      cancelText: null,
      onConfirm: () => undefined,
    });
    expect(cancel).toBeUndefined();
    expect(parent.children).toEqual([confirm]);
    expect(confirm.className).toBe("obplugin-btn mod-warning");
  });
});

function fakeDownloadDoc(): FakeDocument {
  const d = new FakeDocument();
  d.defaultView = { setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number };
  return d;
}

describe("文本下载组件", () => {
  it("downloadText 触发带文件名的下载并延迟回收 Blob URL", () => {
    vi.useFakeTimers();
    const createUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:mock-url");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const d = fakeDownloadDoc();

    downloadText({
      text: '{"a":1}',
      filename: "style-settings.json",
      mime: "application/json",
      doc: d as unknown as Document,
    });

    const link = d.created.find((el) => el.tagName === "A");
    expect(link).toBeDefined();
    expect(link?.href).toBe("blob:mock-url");
    expect(link?.download).toBe("style-settings.json");
    expect(link?.clicked).toBe(true);
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(revokeUrl).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeUrl).toHaveBeenCalledWith("blob:mock-url");
  });

  it("addDownloadButton 点击时现取文本并下载到按钮所属窗口文档", () => {
    vi.useFakeTimers();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:btn");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const d = fakeDownloadDoc();
    const parent = d.createElement("div");
    let text = "first";
    const button = addDownloadButton(node(parent), {
      text: () => text,
      filename: "keys.txt",
      mime: "text/plain;charset=utf-8",
    });

    expect(button.className).toContain("clickable-icon");
    expect(button.getAttribute("data-obplugin-tip")).toBe("1");
    text = "latest";
    fire(button, "click");
    const link = d.created.find((el) => el.tagName === "A");
    expect(link?.download).toBe("keys.txt");
    expect(link?.clicked).toBe(true);
  });
});

describe("自研选择器 / 轻提示", () => {
  it("fuzzyScore 支持子序列命中并拒绝不匹配", async () => {
    const { fuzzyScore } = await import("../src/core/ui/suggest-modal");
    expect(fuzzyScore("", "任意")).toBe(0);
    expect(fuzzyScore("abc", "a-b-c")).not.toBeNull();
    expect(fuzzyScore("abc", "acb")).toBeNull();
    expect(fuzzyScore("笔记", "我的笔记文件")).not.toBeNull();
    // 连续命中分数高于跳字符命中
    expect(fuzzyScore("abc", "abc")!).toBeGreaterThan(fuzzyScore("abc", "a-b-c")!);
  });

  it("无 DOM 环境 new Notice 不抛错", async () => {
    const { Notice } = await import("../src/core/ui/notice");
    expect(() => new Notice("测试提示")).not.toThrow();
  });
});
