import { describe, expect, it } from "vitest";
import { TFile } from "obsidian";
import { ImageResolver } from "../src/features/export/images/resolve";

function pngBytes(width = 10, height = 10): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeFile(path: string): InstanceType<typeof TFile> {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const file = new TFile();
  Object.assign(file, { name, path, extension: name.split(".").pop() ?? "" });
  return file;
}

function makeApp(files: InstanceType<typeof TFile>[], options: { failRead?: boolean } = {}) {
  let getFilesCalls = 0;
  const app = {
    metadataCache: {
      getFirstLinkpathDest: () => null,
    },
    vault: {
      getFiles: () => {
        getFilesCalls++;
        return files;
      },
      getAbstractFileByPath: () => null,
      readBinary: async () => {
        if (options.failRead) throw new Error("磁盘读取失败");
        return pngBytes().buffer;
      },
    },
  };
  return { app, calls: () => getFilesCalls };
}

describe("ImageResolver 全库兜底索引", () => {
  it("多张图片兜底查找只扫描一次 Vault 文件列表", async () => {
    const files = [makeFile("assets/a.png"), makeFile("assets/b.png")];
    const { app, calls } = makeApp(files);
    const resolver = new ImageResolver(app as never, "notes/note.md");

    const first = await resolver.resolve("a.png");
    const second = await resolver.resolve("b.png");

    expect(first.image?.file.path).toBe("assets/a.png");
    expect(second.image?.file.path).toBe("assets/b.png");
    expect(calls()).toBe(1);
  });

  it("同名图片优先当前笔记所在目录", async () => {
    const files = [makeFile("assets/pic.png"), makeFile("notes/pic.png")];
    const { app } = makeApp(files);
    const resolver = new ImageResolver(app as never, "notes/note.md");

    const lookup = await resolver.resolve("pic.png");
    expect(lookup.image?.file.path).toBe("notes/pic.png");
  });

  it("找不到图片时返回可读错误", async () => {
    const { app } = makeApp([makeFile("assets/a.png")]);
    const resolver = new ImageResolver(app as never, "notes/note.md");

    const lookup = await resolver.resolve("missing.png");
    expect(lookup.image).toBeUndefined();
    expect(lookup.error).toContain("找不到该图片");
  });

  it("读取二进制失败时返回读取错误而不是抛出", async () => {
    const { app } = makeApp([makeFile("assets/broken.png")], { failRead: true });
    const resolver = new ImageResolver(app as never, "notes/note.md");

    const lookup = await resolver.resolve("broken.png");
    expect(lookup.image).toBeUndefined();
    expect(lookup.error).toContain("读取图片失败");
  });
});
