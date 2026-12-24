import { describe, expect, it } from "vitest";
import { imageExtension } from "../src/features/gp-review/screenshot-modal";

describe("GP复盘操作截图扩展名识别", () => {
  it("按文件名识别常见图片格式并统一 jpeg 为 jpg", () => {
    expect(imageExtension({ name: "截图.PNG", type: "" })).toBe("png");
    expect(imageExtension({ name: "trade.jpeg", type: "" })).toBe("jpg");
    expect(imageExtension({ name: "a.webp", type: "" })).toBe("webp");
  });

  it("文件名无扩展名时按 MIME 兜底", () => {
    expect(imageExtension({ name: "clipboard", type: "image/png" })).toBe("png");
    expect(imageExtension({ name: "blob", type: "image/jpeg" })).toBe("jpg");
  });

  it("非图片返回 null", () => {
    expect(imageExtension({ name: "notes.txt", type: "text/plain" })).toBeNull();
    expect(imageExtension({ name: "clipboard", type: "" })).toBeNull();
  });
});
