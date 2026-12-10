import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/**
 * 这些规则曾在「撤掉分页」时被整段误删，结果分组头点了不折叠、控件不靠右、
 * 输入框宽度乱跳。用纯文本断言守住最小集合，避免再次整段丢失。
 */
describe("样式设置关键 CSS 守卫", () => {
  it("保留分组折叠规则（靠 class，不写 inline style）", () => {
    expect(css).toContain(".obplugin-scope-group.is-collapsed .obplugin-scope-group-body");
    expect(css).toMatch(/\.obplugin-scope-group\.is-collapsed \.obplugin-scope-group-body\s*\{\s*display:\s*none/);
  });

  it("配置网格列数可配（默认 1 列）、控件右对齐与输入框等宽", () => {
    expect(css).toContain(
      "grid-template-columns: repeat(var(--obplugin-grid-columns, 1), minmax(0, 1fr))",
    );
    expect(css).toContain(".obplugin-scope-grid .obplugin-control-row");
    expect(css).toContain("justify-content: flex-end");
    expect(css).toMatch(/\.obplugin-control-row > input\[type="text"\]/);
  });

  it("没有重新引入被明令禁止的性能旁路", () => {
    expect(css).not.toContain("content-visibility");
    expect(css).not.toMatch(/\.obplugin-scope-block\s*\{[^}]*overflow:\s*hidden/s);
  });
});
