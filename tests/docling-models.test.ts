import { describe, expect, it } from "vitest";
import {
  DOCLING_LAYOUT_MODEL,
  DOCLING_MODELS_DIR,
  DOCLING_MODELS_RELEASE_API,
  DOCLING_MODEL_FILES,
  doclingLayoutModelPath,
  doclingModelTarget,
  doclingModelUrl,
  doclingModelsDir,
  planModelDownloads,
  selectModelAssets,
} from "../src/features/any-to-md/docling-models";

/** 模拟线上 `models-v1` 的 assets（含 1 个 .data 与一堆不该下的文件） */
function release(assets: { name: string; size?: number }[]) {
  return { tag_name: "models-v1", assets };
}

describe("模型清单", () => {
  it("只列 PDF 必需的文件，不含 asr / cf / chunk / picture_classifier", () => {
    expect(DOCLING_MODEL_FILES).toContain("layout_heron.onnx");
    expect(DOCLING_MODEL_FILES).toContain("tableformer/decoder_kv.onnx");
    expect(DOCLING_MODEL_FILES).toHaveLength(9);
    for (const file of DOCLING_MODEL_FILES) {
      expect(file.startsWith("asr/")).toBe(false);
      expect(file.startsWith("cf_")).toBe(false);
      expect(file.toLowerCase()).not.toContain("chunk");
      expect(file.toLowerCase()).not.toContain("picture_classifier");
    }
  });

  it("接口地址与下载地址指向 models-v1", () => {
    expect(DOCLING_MODELS_RELEASE_API).toBe(
      "https://api.github.com/repos/docling-project/docling.rs/releases/tags/models-v1",
    );
    expect(doclingModelUrl("layout_heron.onnx")).toBe(
      "https://github.com/docling-project/docling.rs/releases/download/models-v1/layout_heron.onnx",
    );
  });
});

describe("资产名 → 目标路径", () => {
  it("顶层文件原样落到 .models/", () => {
    expect(doclingModelTarget("layout_heron.onnx")).toBe("layout_heron.onnx");
    expect(doclingModelTarget("ocr_det.onnx")).toBe("ocr_det.onnx");
    expect(doclingModelTarget("ocr_rec_v6_dict.txt")).toBe("ocr_rec_v6_dict.txt");
  });

  it("tableformer 的文件落到 .models/tableformer/", () => {
    expect(doclingModelTarget("tableformer/encoder.onnx")).toBe("tableformer/encoder.onnx");
    expect(doclingModelTarget("encoder.onnx")).toBe("tableformer/encoder.onnx");
    expect(doclingModelTarget("tableformer_encoder.onnx")).toBe("tableformer/encoder.onnx");
    expect(doclingModelTarget("decoder_kv_layers.onnx")).toBe("tableformer/decoder_kv_layers.onnx");
    // Windows 风格分隔符与前后空白也要认
    expect(doclingModelTarget(" tableformer\\bbox.onnx ")).toBe("tableformer/bbox.onnx");
    // 带 .models/ 前缀的写法
    expect(doclingModelTarget(".models/decoder.onnx")).toBe("tableformer/decoder.onnx");
  });

  it(".data 旁文件跟着对应的 .onnx 走", () => {
    expect(doclingModelTarget("encoder.onnx.data")).toBe("tableformer/encoder.onnx.data");
    expect(doclingModelTarget("tableformer/decoder_kv.onnx.data")).toBe(
      "tableformer/decoder_kv.onnx.data",
    );
    expect(doclingModelTarget("bbox.onnx.data")).toBe("tableformer/bbox.onnx.data");
  });

  it("不认识的文件与危险路径返回 null", () => {
    expect(doclingModelTarget("asr/model.onnx")).toBeNull();
    expect(doclingModelTarget("cf_something.onnx")).toBeNull();
    expect(doclingModelTarget("chunk_0001.onnx")).toBeNull();
    expect(doclingModelTarget("picture_classifier.onnx")).toBeNull();
    expect(doclingModelTarget("README.md")).toBeNull();
    // 没有任何对应 .onnx 的旁文件不下
    expect(doclingModelTarget("unknown.onnx.data")).toBeNull();
    expect(doclingModelTarget("../layout_heron.onnx")).toBeNull();
    expect(doclingModelTarget("")).toBeNull();
    expect(doclingModelTarget(null)).toBeNull();
    expect(doclingModelTarget(42)).toBeNull();
  });
});

describe("清单过滤", () => {
  it("只留 PDF 必需资产，体积照抄，顺序稳定", () => {
    const assets = selectModelAssets(
      release([
        { name: "asr/whisper.onnx", size: 100 },
        { name: "cf_0001.onnx", size: 200 },
        { name: "tableformer/decoder.onnx", size: 30 },
        { name: "layout_heron.onnx", size: 10 },
        { name: "encoder.onnx.data", size: 20 },
        { name: "encoder.onnx", size: 40 },
      ]),
    );

    expect(assets.map((asset) => asset.target)).toEqual([
      "layout_heron.onnx",
      "tableformer/encoder.onnx",
      "tableformer/encoder.onnx.data",
      "tableformer/decoder.onnx",
    ]);
    expect(assets[0]).toEqual({ name: "layout_heron.onnx", target: "layout_heron.onnx", size: 10 });
  });

  it("体积缺失或非法时按 0 计；同一目标只留第一个", () => {
    const assets = selectModelAssets(
      release([
        { name: "ocr_det.onnx" },
        { name: "tableformer/bbox.onnx", size: 0 },
        { name: "ocr_det.onnx", size: 999 },
        { name: 123 as unknown as string, size: 5 },
      ]),
    );
    expect(assets).toEqual([
      { name: "ocr_det.onnx", target: "ocr_det.onnx", size: 0 },
      { name: "tableformer/bbox.onnx", target: "tableformer/bbox.onnx", size: 0 },
    ]);
  });

  it("接口返回结构不对时给空清单", () => {
    expect(selectModelAssets(null)).toEqual([]);
    expect(selectModelAssets({})).toEqual([]);
    expect(selectModelAssets({ assets: "nope" })).toEqual([]);
    expect(selectModelAssets(release([]))).toEqual([]);
  });
});

describe("下载计划", () => {
  const assets = selectModelAssets(
    release([
      { name: "layout_heron.onnx", size: 100 },
      { name: "tableformer/encoder.onnx", size: 200 },
      { name: "tableformer/encoder.onnx.data", size: 300 },
      { name: "ocr_det.onnx", size: 400 },
    ]),
  );

  it("全部缺失时都待下载，总字节逐项累加", () => {
    const plan = planModelDownloads(assets, () => false);
    expect(plan.items.every((item) => !item.skip)).toBe(true);
    expect(plan.totalBytes).toBe(1000);
    expect(plan.skippedBytes).toBe(0);
    expect(plan.pendingBytes).toBe(1000);
    expect(plan.pendingCount).toBe(4);
  });

  it("已存在且大小一致的文件跳过，只补缺的", () => {
    const existing = new Map([
      ["layout_heron.onnx", 100],
      // 大小不一致（上次下了一半）：不能算已就绪
      ["tableformer/encoder.onnx", 123],
    ]);
    const plan = planModelDownloads(
      assets,
      (target, size) => existing.get(target) === size,
    );

    expect(plan.items.map((item) => [item.target, item.skip])).toEqual([
      ["layout_heron.onnx", true],
      ["ocr_det.onnx", false],
      ["tableformer/encoder.onnx", false],
      ["tableformer/encoder.onnx.data", false],
    ]);
    expect(plan.totalBytes).toBe(1000);
    expect(plan.skippedBytes).toBe(100);
    expect(plan.pendingBytes).toBe(900);
    expect(plan.pendingCount).toBe(3);
  });

  it("体积未知（0）时只按「存在」判断", () => {
    const unknown = selectModelAssets(release([{ name: "layout_heron.onnx" }]));
    const plan = planModelDownloads(unknown, (target, size) => {
      expect(size).toBe(0);
      return target === DOCLING_LAYOUT_MODEL;
    });
    expect(plan.pendingCount).toBe(0);
    expect(plan.totalBytes).toBe(0);
  });

  it("空清单得到空计划", () => {
    expect(planModelDownloads([], () => false)).toEqual({
      items: [],
      totalBytes: 0,
      skippedBytes: 0,
      pendingBytes: 0,
      pendingCount: 0,
    });
  });
});

describe("模型路径", () => {
  it("模型目录挂在可执行文件目录下", () => {
    const workingDir = "D:/.obplugin/docling/docling-rs-v2.100.1-win-x64-1700000000000";
    expect(DOCLING_MODELS_DIR).toBe(".models");
    expect(doclingModelsDir(workingDir)).toBe(`${workingDir}/.models`);
    expect(doclingLayoutModelPath(workingDir)).toBe(
      `${workingDir}/.models/${DOCLING_LAYOUT_MODEL}`,
    );
  });

  it("反斜杠路径也能定位到模型文件（Node 认两种分隔符）", () => {
    const dir = doclingModelsDir("D:\\.obplugin\\docling\\v1");
    expect(dir.endsWith(`/${DOCLING_MODELS_DIR}`)).toBe(true);
    expect(dir.replace(/\\/g, "/")).toBe("D:/.obplugin/docling/v1/.models");
  });
});
