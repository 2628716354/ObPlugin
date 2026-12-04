import { describe, expect, it } from "vitest";
import { isSafeArchiveEntry } from "../src/features/wiki/runtime/runtime";

describe("运行时压缩包条目校验", () => {
  it("接受普通相对路径", () => {
    expect(isSafeArchiveEntry("claude-agent-acp.exe")).toBe(true);
    expect(isSafeArchiveEntry("bin/node/v22/bin.js")).toBe(true);
    expect(isSafeArchiveEntry("dist/index.js")).toBe(true);
  });

  it("拒绝 Zip Slip 与绝对路径", () => {
    expect(isSafeArchiveEntry("../../vault/note.md")).toBe(false);
    expect(isSafeArchiveEntry("bin/../../../outside")).toBe(false);
    expect(isSafeArchiveEntry("/etc/passwd")).toBe(false);
    expect(isSafeArchiveEntry("C:/Windows/system.ini")).toBe(false);
    expect(isSafeArchiveEntry("..\\..\\outside")).toBe(false);
    expect(isSafeArchiveEntry("")).toBe(false);
  });
});
