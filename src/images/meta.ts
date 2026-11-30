/**
 * 【图片元信息层】
 * docx 的 ImageRun 必须显式提供宽高，因此需要从图片二进制头部读取原始像素尺寸。
 * 只支持 Word 原生可嵌入的格式：PNG / JPEG / GIF / BMP。
 * （WebP、SVG 无法内嵌进 docx，读取时返回 null，由调用方输出文字提示。）
 */
export type ImageFormat = "png" | "jpg" | "gif" | "bmp";

export interface ImageMeta {
  format: ImageFormat;
  width: number;
  height: number;
}

/** 读取图片头部信息；不支持的格式或数据不完整时返回 null */
export function readImageMeta(bytes: Uint8Array): ImageMeta | null {
  if (bytes.length < 24) return null;

  // 用 DataView 读取时，偏移量相对 bytes 自身，不受底层 ArrayBuffer 偏移影响
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG：魔数 89 50 4E 47，IHDR 中宽高位于第 16/20 字节（大端）
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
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
    const width = Math.abs(view.getInt32(18, true));
    const height = Math.abs(view.getInt32(22, true));
    return width > 0 && height > 0 ? { format: "bmp", width, height } : null;
  }

  // JPEG：魔数 FF D8，逐段扫描 SOF 标记（C0~CF，排除 C4/C8/CC）读取宽高
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return readJpegMeta(bytes, view);
  }

  return null;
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
