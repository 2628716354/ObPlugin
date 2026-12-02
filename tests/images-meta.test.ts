import { describe, expect, it } from "vitest";
import { DOCX_IMAGE_FORMATS, readImageMeta } from "../src/features/export/images/meta";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(13);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width, true);
  view.setUint16(8, height, true);
  return bytes;
}

function bmp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(26);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  const view = new DataView(bytes.buffer);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes[0] = 0xff;
  bytes[1] = 0xd8; // SOI
  bytes[2] = 0xff;
  bytes[3] = 0xc0; // SOF0
  const view = new DataView(bytes.buffer);
  view.setUint16(4, 17, false); // 段长度
  bytes[6] = 8; // 精度
  view.setUint16(7, height, false);
  view.setUint16(9, width, false);
  return bytes;
}

function webpVp8x(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([...Buffer.from("RIFF")], 0);
  bytes.set([...Buffer.from("WEBP")], 8);
  bytes.set([...Buffer.from("VP8X")], 12);
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

describe("readImageMeta", () => {
  it("识别 PNG 尺寸", () => {
    expect(readImageMeta(png(800, 600))).toEqual({ format: "png", width: 800, height: 600 });
  });

  it("识别 GIF 尺寸（小端）", () => {
    expect(readImageMeta(gif(320, 240))).toEqual({ format: "gif", width: 320, height: 240 });
  });

  it("识别 BMP 尺寸（高度为负时取绝对值）", () => {
    expect(readImageMeta(bmp(640, -480))).toEqual({ format: "bmp", width: 640, height: 480 });
  });

  it("扫描 JPEG SOF 段读取尺寸", () => {
    expect(readImageMeta(jpeg(1024, 768))).toEqual({ format: "jpg", width: 1024, height: 768 });
  });

  it("识别 WebP（VP8X）尺寸", () => {
    expect(readImageMeta(webpVp8x(500, 400))).toEqual({ format: "webp", width: 500, height: 400 });
  });

  it("用 width/height 或 viewBox 识别 SVG 尺寸", () => {
    const explicit = new TextEncoder().encode('<svg width="120" height="80"></svg>');
    expect(readImageMeta(explicit)).toEqual({ format: "svg", width: 120, height: 80 });

    const viewBox = new TextEncoder().encode('<svg viewBox="0 0 200 100"></svg>');
    expect(readImageMeta(viewBox)).toEqual({ format: "svg", width: 200, height: 100 });
  });

  it("无法识别的数据返回 null", () => {
    expect(readImageMeta(new Uint8Array(0))).toBeNull();
    expect(readImageMeta(new Uint8Array(20))).toBeNull();
    expect(readImageMeta(new TextEncoder().encode("这不是图片，只是一段文本内容而已"))).toBeNull();
  });

  it("DOCX 能力集合不包含 WebP / SVG（限制应由后端声明）", () => {
    expect(DOCX_IMAGE_FORMATS.has("png")).toBe(true);
    expect(DOCX_IMAGE_FORMATS.has("jpg")).toBe(true);
    expect(DOCX_IMAGE_FORMATS.has("webp")).toBe(false);
    expect(DOCX_IMAGE_FORMATS.has("svg")).toBe(false);
  });
});
