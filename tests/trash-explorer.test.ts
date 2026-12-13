import { describe, expect, it } from "vitest";
import { formatFileSize } from "../src/core/format";
import {
  buildTrashViewNodes,
  countTrashNodes,
  formatFolderStats,
  matchesTrashQuery,
  restorePathOf,
  trashBasename,
  trashParentDir,
} from "../src/features/trash-explorer/core";

describe("回收站路径换算", () => {
  it("basename / 父目录兼容两种斜杠", () => {
    expect(trashBasename(".trash/Recipes/华夫饼.md")).toBe("华夫饼.md");
    expect(trashBasename(".trash\\a.md")).toBe("a.md");
    expect(trashParentDir(".trash/Recipes/华夫饼.md")).toBe(".trash/Recipes");
    expect(trashParentDir(".trash/a.md")).toBe(".trash");
    expect(trashParentDir("a.md")).toBe("");
  });

  it("恢复路径 = 去掉 .trash 前缀", () => {
    expect(restorePathOf(".trash/Recipes/华夫饼.md")).toBe("Recipes/华夫饼.md");
    expect(restorePathOf(".trash/图.png")).toBe("图.png");
    expect(restorePathOf(".trash")).toBe("");
    expect(restorePathOf("Recipes/x.md")).toBe("Recipes/x.md");
  });
});

describe("回收站展示", () => {
  it("大小格式化", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(999)).toBe("999 B");
    expect(formatFileSize(2048)).toBe("2.0 KB");
    expect(formatFileSize(1024 ** 2 * 3.5)).toBe("3.5 MB");
    expect(formatFileSize(-5)).toBe("0 B");
  });

  it("文件夹摘要", () => {
    expect(formatFolderStats(["file", "file", "folder"])).toBe("2 个文件，1 个文件夹");
    expect(formatFolderStats([])).toBe("0 个文件，0 个文件夹");
  });
});

describe("回收站搜索", () => {
  it("大小写不敏感，空查询全命中", () => {
    expect(matchesTrashQuery(".trash/Recipes/waffles.md", "WAFF")).toBe(true);
    expect(matchesTrashQuery(".trash/Recipes/x.md", "  ")).toBe(true);
    expect(matchesTrashQuery(".trash/a.md", "zzz")).toBe(false);
  });

  it("文件夹只要有后代命中就保留", () => {
    const tree = [
      {
        path: ".trash/Recipes",
        kind: "folder",
        children: [{ path: ".trash/Recipes/waffles.md", kind: "file", children: [] }],
      },
      { path: ".trash/other.md", kind: "file", children: [] },
    ];
    const nodes = buildTrashViewNodes(tree, "waffles");
    expect(nodes).toHaveLength(1);
    expect(nodes[0].item.path).toBe(".trash/Recipes");
    expect(nodes[0].nodes).toHaveLength(1);
    expect(countTrashNodes(nodes)).toBe(2);
  });

  it("没有命中时返回空树", () => {
    expect(buildTrashViewNodes([{ path: ".trash/a.md", kind: "file" }], "zzz")).toEqual([]);
  });
});
