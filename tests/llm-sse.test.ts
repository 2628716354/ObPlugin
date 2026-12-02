import { describe, expect, it } from "vitest";
import { SSEParser } from "../src/features/wiki/llm/sse";

describe("SSEParser", () => {
  it("跨 chunk 的半行与半条消息都能正确拼接", () => {
    const parser = new SSEParser();
    expect(parser.push("data: hel")).toEqual([]);
    expect(parser.push("lo\n")).toEqual([]);
    expect(parser.push("\n")).toEqual([{ data: "hello" }]);
  });

  it("解析 event 与多行 data", () => {
    const parser = new SSEParser();
    expect(parser.push("event: delta\ndata: line1\ndata: line2\n\n")).toEqual([
      { event: "delta", data: "line1\nline2" },
    ]);
  });

  it("忽略注释与空块", () => {
    const parser = new SSEParser();
    expect(parser.push(": heartbeat\n\n")).toEqual([]);
  });

  it("兼容 CRLF 与跨 chunk 的 \\r\\n", () => {
    const parser = new SSEParser();
    expect(parser.push("data: a\r")).toEqual([]);
    expect(parser.push("\n\r\ndata: b\r\n\r\n")).toEqual([{ data: "a" }, { data: "b" }]);
  });

  it("flush 解析没有结尾空行的最后一条消息", () => {
    const parser = new SSEParser();
    expect(parser.push("data: tail")).toEqual([]);
    expect(parser.flush()).toEqual([{ data: "tail" }]);
    expect(parser.flush()).toEqual([]);
  });

  it("只去掉冒号后的第一个空格", () => {
    const parser = new SSEParser();
    expect(parser.push("data:  two spaces\n\n")).toEqual([{ data: " two spaces" }]);
  });
});
