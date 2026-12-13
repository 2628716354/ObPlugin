import { describe, expect, it } from "vitest";
import { formatFileSize } from "../src/core/format";
import {
  collectReferencedPaths,
  computeUnused,
  extensionOf,
  isAttachmentPath,
  isExcluded,
  isImagePath,
  normalizeDeleteOption,
  normalizeFolder,
  parseExcludedFolders,
  type CandidateFile,
} from "../src/features/clean-images/core";

describe("扩展名分类", () => {
  it("取小写扩展名，点开头的隐藏文件视为没有扩展名", () => {
    expect(extensionOf("附件/图片.PNG")).toBe("png");
    expect(extensionOf("a/b/c.jpeg")).toBe("jpeg");
    expect(extensionOf(".gitignore")).toBe("");
    expect(extensionOf("无扩展名")).toBe("");
    // 目录名里的点不算扩展名
    expect(extensionOf("a.b/文件")).toBe("");
  });

  it("图片按固定扩展名清单识别", () => {
    for (const name of ["a.jpg", "a.JPEG", "a.png", "a.gif", "a.svg", "a.bmp", "a.webp"]) {
      expect(isImagePath(`附件/${name}`)).toBe(true);
    }
    expect(isImagePath("附件/说明.md")).toBe(false);
    expect(isImagePath("附件/论文.pdf")).toBe(false);
  });

  it("附件是除 Markdown 笔记以外的文件", () => {
    expect(isAttachmentPath("附件/论文.pdf")).toBe(true);
    expect(isAttachmentPath("附件/图.png")).toBe(true);
    expect(isAttachmentPath("白板.canvas")).toBe(true);
    expect(isAttachmentPath("笔记.md")).toBe(false);
    expect(isAttachmentPath("笔记.markdown")).toBe(false);
    // 没有扩展名的文件不参与附件清理
    expect(isAttachmentPath("附件/无扩展名")).toBe(false);
  });
});

describe("排除目录", () => {
  it("规整斜杠与首尾空白", () => {
    expect(normalizeFolder("  \\素材\\待用\\  ")).toBe("素材/待用");
    expect(normalizeFolder("/attachments/")).toBe("attachments");
    expect(normalizeFolder("   ")).toBe("");
  });

  it("解析时支持中英文逗号、分号与换行，去空去重", () => {
    expect(parseExcludedFolders("素材, attachments\n素材\n\n ; 图库 ")).toEqual([
      "素材",
      "attachments",
      "图库",
    ]);
    expect(parseExcludedFolders("")).toEqual([]);
  });

  it("不勾子目录时只排除该目录的直接文件", () => {
    const folders = ["素材"];
    expect(isExcluded("素材/a.png", folders, false)).toBe(true);
    expect(isExcluded("素材/子目录/a.png", folders, false)).toBe(false);
    expect(isExcluded("其他/a.png", folders, false)).toBe(false);
  });

  it("勾上子目录后连同子孙目录一起排除", () => {
    const folders = ["素材"];
    expect(isExcluded("素材/a.png", folders, true)).toBe(true);
    expect(isExcluded("素材/子目录/更深/a.png", folders, true)).toBe(true);
    expect(isExcluded("素材库/a.png", folders, true)).toBe(false);
  });

  it("路径比较不区分大小写（Windows 上手写大小写不应失效）", () => {
    expect(isExcluded("Attachments/A.png", ["attachments"], false)).toBe(true);
    expect(isExcluded("attachments/sub/A.png", ["Attachments"], true)).toBe(true);
  });
});

describe("collectReferencedPaths", () => {
  it("汇总所有源文件指向的目标路径并去重", () => {
    const referenced = collectReferencedPaths({
      "笔记/一.md": { "附件/图.png": 2, "笔记/二.md": 1 },
      "笔记/二.md": { "附件/图.png": 1, "附件/文档.pdf": 1 },
      "空白.md": {},
    });
    expect([...referenced].sort()).toEqual(["笔记/二.md", "附件/图.png", "附件/文档.pdf"]);
  });

  it("空对象不报错", () => {
    expect(collectReferencedPaths({}).size).toBe(0);
  });
});

describe("computeUnused", () => {
  const files: CandidateFile[] = [
    { path: "根图.png", size: 100 },
    { path: "附件/未引用.png", size: 200 },
    { path: "附件/已引用.png", size: 300 },
    { path: "附件/论文.pdf", size: 400 },
    { path: "素材/库存.png", size: 500 },
    { path: "笔记.md", size: 50 },
  ];
  const referenced = new Set(["附件/已引用.png"]);

  it("图片模式只保留未被引用的图片，并跳过排除目录", () => {
    const unused = computeUnused(files, {
      kind: "image",
      referenced,
      excludedFolders: ["素材"],
      includeSubfolders: false,
    });
    expect(unused.map((file) => file.path)).toEqual(["根图.png", "附件/未引用.png"]);
  });

  it("附件模式包含其它非 Markdown 文件", () => {
    const unused = computeUnused(files, { kind: "attachment", referenced });
    expect(unused.map((file) => file.path)).toEqual([
      "根图.png",
      "附件/未引用.png",
      "附件/论文.pdf",
      "素材/库存.png",
    ]);
  });

  it("全部被引用或排除时返回空列表", () => {
    const unused = computeUnused(files, {
      kind: "attachment",
      referenced: new Set(files.map((file) => file.path)),
    });
    expect(unused).toEqual([]);
  });
});

describe("删除去向与体积文案", () => {
  it("认不出的删除去向回落到 Obsidian 回收站", () => {
    expect(normalizeDeleteOption("permanent")).toBe("permanent");
    expect(normalizeDeleteOption("system-trash")).toBe("system-trash");
    expect(normalizeDeleteOption("obsidian-trash")).toBe("obsidian-trash");
    expect(normalizeDeleteOption("delete")).toBe("obsidian-trash");
    expect(normalizeDeleteOption(undefined)).toBe("obsidian-trash");
  });

  it("体积按 1024 进制，0 与非法值显示 0 B", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(-1)).toBe("0 B");
    expect(formatFileSize(Number.NaN)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
