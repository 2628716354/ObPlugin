import { describe, expect, it } from "vitest";
import { replaceAllLiteral, resolvePathVariables } from "../src/core/save";

describe("路径模板变量", () => {
  const now = new Date(2026, 11, 13, 9, 5, 7);

  it("替换目录 / 文件名里支持的变量", () => {
    expect(resolvePathVariables("导出/{{year}}/{{month}}", { now })).toBe("导出/2026/12");
    expect(resolvePathVariables("{{fileName}}-{{date}}", { fileName: "日记.md", now })).toBe(
      "日记-2026-12-13",
    );
    expect(resolvePathVariables("{{time}}-{{day}}", { now })).toBe("09-05-07-13");
    expect(resolvePathVariables("{{datetime}}", { now })).toBe("2026-12-13-09-05-07");
    expect(resolvePathVariables("{{timestamp}}", { now })).toBe(String(now.getTime()));
    expect(resolvePathVariables("{{vaultName}}", { vaultName: "我的库" })).toBe("我的库");
  });

  it("未知变量与不含变量的路径原样返回", () => {
    expect(resolvePathVariables("{{nope}}/a", { now })).toBe("{{nope}}/a");
    expect(resolvePathVariables("普通目录", { now })).toBe("普通目录");
  });

  it("字面替换不解释 $ 特殊模式", () => {
    expect(replaceAllLiteral("$$\nx\n$$", "$$", "$&")).toBe("$&\nx\n$&");
    expect(replaceAllLiteral("路径A", "A", "$1")).toBe("路径$1");
    expect(replaceAllLiteral("abc", "", "x")).toBe("abc");
  });
});
