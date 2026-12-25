import { describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";
import * as nodePath from "node:path";
import { stringArray, uniqueStrings } from "../src/core/array";
import { extractArchive, extractZipToDirectory } from "../src/core/archive";
import { toArrayBuffer } from "../src/core/bytes";
import { randomId } from "../src/core/id";
import { stepFenceState, stripObsidianComments } from "../src/core/markdown";
import { asRecord, isRecord } from "../src/core/object";
import { fileExtension, safeDecodeUri, splitName } from "../src/core/paths";
import { switchRow } from "../src/core/settings/setting-row";
import { activeDocument, focusedDocument } from "../src/core/ui/active-document";
import { clipboardFiles } from "../src/core/ui/file-drop";
import { toError } from "../src/core/errors";
import { absoluteVaultPath, vaultBasePath } from "../src/core/vault-fs";
import { exportTableStyleCss } from "../src/features/export/render/table-style";
import { rewriteTextNodes } from "../src/features/export/markdown/tree";
import { createPanelHost } from "../src/features/style-settings/ui/panel-host";
import { excerpt, stripCodeFence } from "../src/features/wiki/logic/json";

describe("core/object", () => {
  it("只认普通对象，数组与 null 不算", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("x")).toBe(false);
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord("x")).toEqual({});
  });
});

describe("core/array", () => {
  it("只保留字符串元素，非数组返回空数组", () => {
    expect(stringArray(["a", 1, null, "b"])).toEqual(["a", "b"]);
    expect(stringArray("a")).toEqual([]);
    expect(stringArray(undefined)).toEqual([]);
  });

  it("去重去空并保持首次出现顺序", () => {
    expect(uniqueStrings(["b", "a", "", "b", "a", "c"])).toEqual(["b", "a", "c"]);
  });
});

describe("core/id", () => {
  it("生成只含小写字母数字的短 id", () => {
    const id = randomId();
    expect(id).toMatch(/^[0-9a-z]{7,}$/);
    expect(randomId()).not.toBe("");
  });
});

describe("core/paths", () => {
  it("非法 URI 编码原样返回，合法编码解码", () => {
    expect(safeDecodeUri("%E4%B8%AD%E6%96%87.md")).toBe("中文.md");
    expect(safeDecodeUri("100%")).toBe("100%");
    expect(safeDecodeUri("plain.md")).toBe("plain.md");
  });

  it("取小写扩展名，点开头与无扩展名返回空串", () => {
    expect(fileExtension("资料/报告.DOCX")).toBe("docx");
    expect(fileExtension("资料\\报告.PDF")).toBe("pdf");
    expect(fileExtension("a.b/文件")).toBe("");
    expect(fileExtension(".gitignore")).toBe("");
    expect(fileExtension("README")).toBe("");
  });
});

describe("core/vault-fs", () => {
  it("移动端 / 无 getBasePath 返回空串，桌面端取适配器路径", () => {
    const mobile = { vault: { adapter: {} } } as never;
    const desktop = { vault: { adapter: { getBasePath: () => "D:/Vault" } } } as never;
    expect(vaultBasePath(mobile)).toBe("");
    expect(vaultBasePath(desktop)).toBe("D:/Vault");
  });
});

describe("core/settings/setting-row switchRow", () => {
  it("生成 inline 开关行并转义属性", () => {
    const html = switchRow({
      title: "只展开当前标题",
      tip: ["第一条", "第二条"],
      model: "floatingTocCurrentPathOnly",
      change: "persistFloatingToc",
      note: "补充说明",
    });
    expect(html).toContain("obplugin-field--row");
    expect(html).toContain('x-model="floatingTocCurrentPathOnly"');
    expect(html).toContain('x-on:change="persistFloatingToc"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("obplugin-card-desc");
  });
});

describe("features/export/markdown/tree", () => {
  it("递归切分 text 节点，children 原样保留其它节点", () => {
    const textNode = { type: "text", value: "a [[b]] c" };
    const strongNode = { type: "strong", children: [{ type: "text", value: "x [[y]]" }] };
    const tree = { children: [textNode, strongNode] };
    rewriteTextNodes(tree, (value) => {
      if (!value.includes("[[")) return null;
      return value.split(/(\[\[.*?\]\])/).filter(Boolean).map((part) =>
        part.startsWith("[[") ? { type: "wiki", value: part } : { type: "text", value: part },
      );
    });
    expect(tree.children).toEqual([
      { type: "text", value: "a " },
      { type: "wiki", value: "[[b]]" },
      { type: "text", value: " c" },
      strongNode,
    ]);
    expect((tree.children[3] as { children: unknown[] }).children).toEqual([
      { type: "text", value: "x " },
      { type: "wiki", value: "[[y]]" },
    ]);
  });
});

describe("core/bytes toArrayBuffer", () => {
  it("只拷贝视图覆盖的字节区间，不带出底层多余内存", () => {
    const backing = new Uint8Array([1, 2, 3, 4, 5]);
    const view = backing.subarray(1, 4);
    const buffer = toArrayBuffer(view);
    expect(buffer.byteLength).toBe(3);
    expect(Array.from(new Uint8Array(buffer))).toEqual([2, 3, 4]);
    expect(buffer).not.toBe(backing.buffer);
  });
});

describe("core/paths splitName", () => {
  it("拆出主名与带点扩展名，点开头文件与无扩展名不拆", () => {
    expect(splitName("report.final.docx")).toEqual({ base: "report.final", ext: ".docx" });
    expect(splitName(".gitignore")).toEqual({ base: ".gitignore", ext: "" });
    expect(splitName("README")).toEqual({ base: "README", ext: "" });
  });
});

describe("core/markdown stripObsidianComments", () => {
  it("删除单行 / 跨行注释，围栏代码块内保持原样", () => {
    expect(stripObsidianComments("a %%hidden%% b")).toBe("a  b");
    expect(stripObsidianComments("before\n%% start\nmiddle\nend %%\nafter")).toBe("before\nafter");
    const fenced = "```\n%%keep%%\n```";
    expect(stripObsidianComments(fenced)).toBe(fenced);
    expect(stripObsidianComments("plain")).toBe("plain");
  });

  it("围栏状态机：开围栏 / 其它围栏符号不关闭 / 同符号关闭", () => {
    expect(stepFenceState("", "```ts")).toEqual({ fence: "`", isFenceLine: true });
    expect(stepFenceState("`", "正文")).toEqual({ fence: "`", isFenceLine: false });
    expect(stepFenceState("`", "~~~")).toEqual({ fence: "`", isFenceLine: true });
    expect(stepFenceState("`", "  ```")).toEqual({ fence: "", isFenceLine: true });
    expect(stepFenceState("", "正文")).toEqual({ fence: "", isFenceLine: false });
  });
});

describe("core/errors toError", () => {
  it("Error 原样返回，非 Error 包成 Error", () => {
    const original = new Error("boom");
    expect(toError(original)).toBe(original);
    const wrapped = toError("坏值");
    expect(wrapped).toBeInstanceOf(Error);
    expect(wrapped.message).toBe("坏值");
  });
});

describe("core/ui/file-drop clipboardFiles", () => {
  it("合并 files 与 items 并去重同名同大小文件", () => {
    const make = (name: string, size: number): File =>
      ({ name, size } as unknown as File);
    const a = make("a.zip", 10);
    const b = make("b.zip", 20);
    const data = {
      files: [a],
      items: [
        { kind: "file", getAsFile: () => a },
        { kind: "string", getAsFile: () => null },
        { kind: "file", getAsFile: () => b },
      ],
    } as unknown as DataTransfer;
    expect(clipboardFiles(data)).toEqual([a, b]);
    expect(clipboardFiles(null)).toEqual([]);
  });
});

describe("features/wiki/logic/json", () => {
  it("剥掉 ```json 围栏或截取首个对象", () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('说明文字 {"a":1} 后缀')).toBe('{"a":1}');
    expect(stripCodeFence("not json")).toBe("not json");
  });

  it("excerpt 空串提示，超长截断并标总字数", () => {
    expect(excerpt("   ")).toBe("（空）");
    expect(excerpt("abc")).toBe("abc");
    expect(excerpt("x".repeat(20), 10)).toBe(`${"x".repeat(10)}\n…（共 20 字，已截断）`);
  });
});

describe("core/archive", () => {
  function fakeNode(zipBytes: Uint8Array, failTar = false) {
    const files: Record<string, Uint8Array> = {};
    const modes: Record<string, number | undefined> = {};
    const node = {
      fs: {
        readFileSync: () => zipBytes,
        mkdirSync: vi.fn(),
        writeFileSync: vi.fn((target: string, data: Uint8Array) => {
          files[target] = data;
        }),
        chmodSync: vi.fn((target: string, mode: number) => {
          modes[target] = mode;
        }),
      },
      path: nodePath,
      childProcess: {
        execFileSync: vi.fn(() => {
          if (failTar) throw new Error("no tar");
        }),
      },
    };
    return { node: node as never, files, modes };
  }

  it("跳过 __MACOSX 与目录条目，普通文件写入且 .exe 不加执行位", () => {
    const zip = zipSync({
      "bin/tool.sh": strToU8("echo"),
      "bin/app.exe": strToU8("MZ"),
      "__MACOSX/._tool.sh": strToU8("meta"),
      "empty/": new Uint8Array(0),
    });
    const { node, files, modes } = fakeNode(zip);
    extractZipToDirectory(node, "/tmp/a.zip", "/out");
    const keys = Object.keys(files).map((key) => key.replace(/\\/g, "/"));
    expect(keys.sort()).toEqual(["/out/bin/app.exe", "/out/bin/tool.sh"]);
    expect(modes[nodePath.join("/out", "bin/app.exe")]).toBeUndefined();
    expect(modes[nodePath.join("/out", "bin/tool.sh")]).toBe(0o755);
  });

  it("不安全条目路径直接抛错并中止", () => {
    const zip = zipSync({ "../evil.txt": strToU8("x") });
    const { node, files } = fakeNode(zip);
    expect(() => extractZipToDirectory(node, "/tmp/a.zip", "/out")).toThrow(
      /不安全的路径/,
    );
    expect(Object.keys(files)).toHaveLength(0);
  });

  it("extractArchive 先试系统 tar，zip 失败降级解压，tar.gz 失败直接报错", () => {
    const zip = zipSync({ "a.txt": strToU8("a") });
    const zipCase = fakeNode(zip, true);
    extractArchive(zipCase.node, "/tmp/a.zip", "/out", "zip");
    expect(Object.keys(zipCase.files)).toHaveLength(1);

    const tgzCase = fakeNode(zip, true);
    expect(() => extractArchive(tgzCase.node, "/tmp/a.tar.gz", "/out", "tar.gz")).toThrow(
      /无法解压 tar.gz/,
    );
  });
});

describe("core/vault-fs absoluteVaultPath", () => {
  it("移动端返回 null，桌面端用 path.join 拼绝对路径", () => {
    const original = (globalThis as { require?: unknown }).require;
    try {
      (globalThis as { require?: unknown }).require = (id: string) =>
        id === "path" ? nodePath : null;
      const desktop = { vault: { adapter: { getBasePath: () => "D:/Vault" } } } as never;
      expect(absoluteVaultPath(desktop, "a/b.md")).toBe(nodePath.join("D:/Vault", "a/b.md"));
      const mobile = { vault: { adapter: {} } } as never;
      expect(absoluteVaultPath(mobile, "a/b.md")).toBeNull();
    } finally {
      (globalThis as { require?: unknown }).require = original;
    }
  });
});

describe("features/style-settings/ui/panel-host", () => {
  it("PanelHost 各项映射到 runtime 对应方法并透传参数", () => {
    const runtime = {
      store: {},
      getCSSVar: vi.fn(() => "#fff"),
      importValues: vi.fn(),
      rerenderPanels: vi.fn(),
      schemes: [],
      reloadSchemes: vi.fn(),
      saveScheme: vi.fn(),
      createScheme: vi.fn(),
      updateScheme: vi.fn(),
      deleteScheme: vi.fn(),
      applyScheme: vi.fn(),
      getGridColumns: vi.fn(() => 2),
      setGridColumns: vi.fn(),
    };
    const openPreview = vi.fn();
    const host = createPanelHost({} as never, runtime as never, openPreview);
    expect(host.getCSSVar("x")).toBe("#fff");
    host.applyScheme("s1");
    host.createScheme("n", { a: "b" });
    host.updateScheme("s1", "n2", { a: "c" });
    host.deleteScheme("s1");
    host.setGridColumns(3);
    host.openPreview([]);
    expect(runtime.applyScheme).toHaveBeenCalledWith("s1");
    expect(runtime.createScheme).toHaveBeenCalledWith("n", { a: "b" });
    expect(runtime.updateScheme).toHaveBeenCalledWith("s1", "n2", { a: "c" });
    expect(runtime.deleteScheme).toHaveBeenCalledWith("s1");
    expect(runtime.setGridColumns).toHaveBeenCalledWith(3);
    expect(host.getGridColumns()).toBe(2);
    expect(openPreview).toHaveBeenCalledWith([]);
  });
});

describe("features/export/render/table-style", () => {
  it("共用表格规则，freeze 开启时才追加冻结首列规则", () => {
    const plain = exportTableStyleCss({ zebraColor: "#f4f4f4" });
    expect(plain).toContain("background-color: #f4f4f4;");
    expect(plain).toContain(".obplugin-export-table.tp-three-line");
    expect(plain).not.toContain("tp-freeze");
    const frozen = exportTableStyleCss({ zebraColor: "#f6f6f6", freeze: true });
    expect(frozen).toContain("tp-freeze");
    expect(frozen).toContain("#f6f6f6");
  });
});

describe("core/ui/active-document", () => {
  it("activeDocument 优先 globalThis.activeDocument，退 document；focusedDocument 再退 activeLeaf", () => {
    const scope = globalThis as { activeDocument?: Document; document?: Document; require?: unknown };
    const prevActive = scope.activeDocument;
    const prevDoc = scope.document;
    const active = { name: "active" } as unknown as Document;
    const globalDoc = { name: "doc" } as unknown as Document;
    const leafDoc = { name: "leaf" } as unknown as Document;
    try {
      delete scope.activeDocument;
      scope.document = globalDoc;
      expect(activeDocument()).toBe(globalDoc);
      expect(focusedDocument()).toBe(globalDoc);

      const app = { workspace: { activeLeaf: { view: { containerEl: { ownerDocument: leafDoc } } } } };
      expect(focusedDocument(app)).toBe(leafDoc);

      scope.activeDocument = active;
      expect(activeDocument()).toBe(active);
      expect(focusedDocument(app)).toBe(active);
    } finally {
      if (prevActive === undefined) delete scope.activeDocument;
      else scope.activeDocument = prevActive;
      if (prevDoc === undefined) delete scope.document;
      else scope.document = prevDoc;
    }
  });
});
