/**
 * 【图片元信息层】
 * 从二进制头部读取格式与原始像素尺寸，供两个渲染后端共用。
 *
 * 注意：**这里只做「识别」，不做「能力限制」**。Chromium 能渲染 WebP/SVG，
 * 但 docx 的 ImageRun 只能嵌 PNG/JPEG/GIF/BMP，格式是否可用由各后端自己判断
 * （见 DOCX_IMAGE_FORMATS），不要再把 docx 的限制写进公共解析层。
 */
export type ImageFormat = "png" | "jpg" | "gif" | "bmp" | "webp" | "svg";

/** docx 的 ImageRun 仅支持这四种，其余格式只能走 HTML/PDF 渲染 */
export const DOCX_IMAGE_FORMATS: ReadonlySet<ImageFormat> = new Set<ImageFormat>([
  "png",
  "jpg",
  "gif",
  "bmp",
]);

export interface ImageMeta {
  format: ImageFormat;
  width: number;
  height: number;
}

/** 读取图片头部信息；不支持的格式或数据不完整时返回 null */
export function readImageMeta(bytes: Uint8Array): ImageMeta | null {
  if (bytes.length < 12) return null;

  // 用 DataView 读取时，偏移量相对 bytes 自身，不受底层 ArrayBuffer 偏移影响
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG：魔数 89 50 4E 47，IHDR 中宽高位于第 16/20 字节（大端）
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    if (bytes.length < 24) return null;
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { format: "png", width, height } : null;
  }

  // GIF：魔数 GIF8，逻辑屏幕宽高位于第 6/8 字节（小端）
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { format: "gif", width, height } : null;
  }

  // BMP：魔数 BM，BITMAPINFOHEADER 中宽高位于第 18/22 字节（小端，高度可能为负）
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    if (bytes.length < 26) return null;
    const width = Math.abs(view.getInt32(18, true));
    const height = Math.abs(view.getInt32(22, true));
    return width > 0 && height > 0 ? { format: "bmp", width, height } : null;
  }

  // JPEG：魔数 FF D8，逐段扫描 SOF 标记（C0~CF，排除 C4/C8/CC）读取宽高
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return readJpegMeta(bytes, view);
  }

  // WebP：RIFF....WEBP
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return readWebpMeta(bytes, view);
  }

  // SVG：纯文本，取开头一段解析 <svg> 标签
  if (isSvg(bytes)) return readSvgMeta(bytes);

  return null;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function readJpegMeta(bytes: Uint8Array, view: DataView): ImageMeta | null {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }

    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset++; // 填充字节
      continue;
    }
    // 无载荷的标记：SOI、TEM、RST0~RST7
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    const segmentLength = view.getUint16(offset + 2, false);
    // SOF 段：长度(2) 精度(1) 高(2) 宽(2) ...
    if (isStartOfFrame(marker)) {
      const height = view.getUint16(offset + 5, false);
      const width = view.getUint16(offset + 7, false);
      return width > 0 && height > 0 ? { format: "jpg", width, height } : null;
    }

    if (segmentLength < 2) break; // 数据异常，避免死循环
    offset += 2 + segmentLength;
  }
  return null;
}

function isStartOfFrame(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 && // DHT
    marker !== 0xc8 && // JPG
    marker !== 0xcc // DAC
  );
}

/** 解析 WebP 的 VP8 / VP8L / VP8X 三种头部 */
function readWebpMeta(bytes: Uint8Array, view: DataView): ImageMeta | null {
  if (bytes.length < 30) return null;
  const chunk = ascii(bytes, 12, 4);
  let width = 0;
  let height = 0;

  if (chunk === "VP8X") {
    // chunk data 从 20 起：1 字节 flags + 3 字节保留 + 3 字节宽-1 + 3 字节高-1
    width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
  } else if (chunk === "VP8L") {
    // chunk data 从 20 起：1 字节签名 + 4 字节位打包（14bit 宽-1 + 14bit 高-1）
    const bits = view.getUint32(21, true);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (chunk === "VP8 ") {
    // 有损 WebP：在帧头里找起始码 9d 01 2a，后跟 16bit 宽/高（低 14 位有效）
    const limit = Math.min(bytes.length - 6, 20 + 4096);
    for (let i = 20; i < limit; i++) {
      if (bytes[i] === 0x9d && bytes[i + 1] === 0x01 && bytes[i + 2] === 0x2a) {
        width = view.getUint16(i + 3, true) & 0x3fff;
        height = view.getUint16(i + 5, true) & 0x3fff;
        break;
      }
    }
  }

  return width > 0 && height > 0 ? { format: "webp", width, height } : null;
}

function isSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 512));
  return /<svg[\s>]/i.test(head);
}

/** SVG 没有固有像素尺寸，优先 width/height，其次 viewBox，都没有给保守默认值 */
function readSvgMeta(bytes: Uint8Array): ImageMeta {
  const head = new TextDecoder().decode(bytes.subarray(0, 4096));
  const attrs = /<svg\b([^>]*)>/i.exec(head)?.[1] ?? "";
  const widthAttr = /(?:^|\s)width\s*=\s*["']?([\d.]+)/i.exec(attrs);
  const heightAttr = /(?:^|\s)height\s*=\s*["']?([\d.]+)/i.exec(attrs);
  const viewBox = /(?:^|\s)viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/i.exec(attrs);

  const width = Number(widthAttr?.[1]) || Number(viewBox?.[1]) || 480;
  const height = Number(heightAttr?.[1]) || Number(viewBox?.[2]) || 320;
  return { format: "svg", width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}
