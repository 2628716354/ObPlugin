/**
 * 图片节点解析（DOCX / PDF 共用）。
 * 统一「取链接 → resolver 查文件读二进制 → 返回结构化结果」，
 * 缺失原因与提示文案也在这里收敛，两个后端不再各写一份 shortName / 【图片缺失】。
 */
import type { ImageMeta } from "../images/meta";
import type { ImageResolver } from "../images/resolve";
import { imageRefOf, type ImageRef, type MdNode } from "./types";

export interface ResolvedInlineImage {
  ref: ImageRef;
  bytes: Uint8Array;
  meta: ImageMeta;
}

export interface InlineImageLookup {
  ref: ImageRef;
  image?: ResolvedInlineImage;
  /** 缺失原因，便于排查与导出后提示 */
  reason?: string;
}

/** 图片字节 → data URI（PDF / HTML 单文件共用；SVG 与 jpg 的 mime 需要特判） */
export function imageDataUri(image: ResolvedInlineImage): string {
  const format = String(image.meta.format);
  const mime = format === "svg" ? "svg+xml" : format === "jpg" ? "jpeg" : format;
  return `data:image/${mime};base64,${Buffer.from(image.bytes).toString("base64")}`;
}

export async function resolveInlineImage(
  node: MdNode,
  resolver: ImageResolver,
): Promise<InlineImageLookup> {
  const ref = imageRefOf(node);
  if (!ref.linkpath) return { ref, reason: "图片路径为空" };

  const lookup = await resolver.resolve(ref.linkpath);
  if (!lookup.image) return { ref, reason: lookup.error ?? "未知原因" };

  return {
    ref,
    image: { ref, bytes: lookup.image.bytes, meta: lookup.image.meta },
  };
}
