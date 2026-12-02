/**
 * DOCX 测试共用工具：跑完整构建链路后把 zip 里关心的 XML 解出来。
 * 只做断言用的产物检查，不参与插件打包。
 */
import { Packer } from "docx";
import { strFromU8, unzipSync } from "fflate";
import { buildDocument } from "../src/features/export/docx/builder";
import type { ImageResolver } from "../src/features/export/images/resolve";
import { parseMarkdown } from "../src/features/export/markdown/parse";

/** 这些用例不涉及图片，解析阶段统一当作「找不到」 */
export const noImageResolver = {
  resolve: async () => ({ error: "测试环境无图片" }),
} as unknown as ImageResolver;

export async function packDocx(markdown: string) {
  const { doc } = await buildDocument(parseMarkdown(markdown), noImageResolver, "测试");
  const files = unzipSync(new Uint8Array(await Packer.toBuffer(doc)));
  return {
    numbering: strFromU8(files["word/numbering.xml"] ?? new Uint8Array()),
    document: strFromU8(files["word/document.xml"] ?? new Uint8Array()),
    styles: strFromU8(files["word/styles.xml"] ?? new Uint8Array()),
  };
}
