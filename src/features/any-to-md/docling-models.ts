/**
 * docling.rs 的 PDF 版面分析模型（上游 `models-v1` Release）清单与下载计划。
 *
 * 转 PDF 时 docling 会在「可执行文件所在目录」的 `.models/` 下找 ONNX 模型：
 * 数字版 PDF 走自带文字层、不需要模型；扫描件与表格识别才需要。整套模型几百 MB，
 * 不随插件分发，由用户在设置里手动点「下载 PDF 模型」——所以这里只保留 PDF 必需的那几件，
 * asr（语音）/ picture_classifier / chunk 等一概不下。
 *
 * 本文件不碰 obsidian / Node / DOM：只做「资产名 → 目标路径」的映射、清单过滤与下载计划，
 * 可以直接单测；真正的网络请求与落盘在 `runtime.ts`。
 */
import { joinPath } from "./platform";

/** 模型在「可执行文件目录」下的落地目录名 */
export const DOCLING_MODELS_DIR = ".models";

/** `models-v1` 的资产列表接口：既能拿体积，也能确认哪些 `.data` 旁文件真的存在 */
export const DOCLING_MODELS_RELEASE_API =
  "https://api.github.com/repos/docling-project/docling.rs/releases/tags/models-v1";

/** `models-v1` 的资产下载根地址 */
const DOCLING_MODELS_RELEASE_BASE =
  "https://github.com/docling-project/docling.rs/releases/download/models-v1";

/** 判断「模型已就绪」用的标志文件（相对 `.models`） */
export const DOCLING_LAYOUT_MODEL = "layout_heron.onnx";

/** 提示里用的体积（点按钮之前拿不到 assets，先给个经验值） */
export const DOCLING_MODELS_SIZE_HINT = "约 200~300MB";

/**
 * PDF 必需的模型文件（相对 `.models`；顺序即下载顺序）。
 * 只在清单里、不在这个列表里的资产（asr/*、cf_*、chunk、picture_classifier）一律不下。
 */
export const DOCLING_MODEL_FILES = [
  "layout_heron.onnx",
  "ocr_det.onnx",
  "ocr_rec_v6.onnx",
  "ocr_rec_v6_dict.txt",
  "tableformer/encoder.onnx",
  "tableformer/decoder.onnx",
  "tableformer/decoder_kv.onnx",
  "tableformer/decoder_kv_layers.onnx",
  "tableformer/bbox.onnx",
] as const;

/** 小写相对路径 → 清单里的标准写法 */
const TARGETS = new Map<string, string>();

/** 文件名 → 清单里的标准写法；同名（歧义）时置空，避免张冠李戴 */
const BY_BASENAME = new Map<string, string>();

for (const file of DOCLING_MODEL_FILES) {
  TARGETS.set(file.toLowerCase(), file);
  const base = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
  BY_BASENAME.set(base, BY_BASENAME.has(base) ? "" : file);
}

/** 资产名规范化：统一分隔符、去掉 `./` 与 `.models/` 前缀、转小写 */
function normalizeAssetName(name: string): string {
  return name
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\.models\//i, "")
    .replace(/^\/+/, "")
    .toLowerCase();
}

/** 文件名 → 清单路径；歧义（同名多份）时返回 null */
function byBasename(base: string): string | null {
  const found = BY_BASENAME.get(base);
  return found && found.length > 0 ? found : null;
}

/**
 * 资产名 → 在 `.models` 内的目标相对路径；不是 PDF 必需的文件返回 null。
 *
 * 兼容三种写法：完整相对路径（`tableformer/encoder.onnx`）、只有文件名
 * （`encoder.onnx`，按文件名反查目录）、以及带 `tableformer_` / `tableformer-` 前缀的
 * 扁平命名（`tableformer_encoder.onnx`）。`.data` 旁文件跟着它对应的 `.onnx` 走。
 */
export function doclingModelTarget(assetName: unknown): string | null {
  if (typeof assetName !== "string") return null;
  const normalized = normalizeAssetName(assetName);
  if (!normalized || normalized.split("/").includes("..")) return null;

  const exact = TARGETS.get(normalized);
  if (exact) return exact;

  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  const flatBase = base.replace(/^tableformer[-_]/, "");
  const direct = byBasename(base) ?? byBasename(flatBase);
  if (direct) return direct;
  if (!base.endsWith(".data")) return null;

  // encoder.onnx.data 这类旁文件：必须有一份同名的 .onnx 在清单里才跟着下
  const onnx = base.slice(0, -".data".length);
  const owner = byBasename(onnx) ?? byBasename(onnx.replace(/^tableformer[-_]/, ""));
  return owner ? `${owner}.data` : null;
}

/** 一个要下载的模型资产 */
export interface DoclingModelAsset {
  /** Release 上的资产名（用于拼下载地址） */
  name: string;
  /** 体积（字节）；接口没给时是 0 */
  size: number;
  /** 落到 `.models` 内的相对路径 */
  target: string;
}

/** 清单里的位置，用于稳定排序 */
const ORDER = new Map<string, number>(
  DOCLING_MODEL_FILES.map((file, index): [string, number] => [file, index]),
);

/** 清单里的排序：先按必需清单顺序，`.data` 排在它对应的 `.onnx` 后面 */
function targetOrder(target: string): number {
  const isData = target.endsWith(".data");
  const base = isData ? target.slice(0, -".data".length) : target;
  const index = ORDER.get(base) ?? DOCLING_MODEL_FILES.length;
  return index * 2 + (isData ? 1 : 0);
}

/**
 * 从 Release 接口的返回里筛出 PDF 需要的资产。
 * 认不出的资产（asr / cf / chunk / picture_classifier …）直接丢掉；同一目标重复时只留第一个。
 */
export function selectModelAssets(release: unknown): DoclingModelAsset[] {
  const assets = (release as { assets?: unknown } | null | undefined)?.assets;
  if (!Array.isArray(assets)) return [];

  const found = new Map<string, DoclingModelAsset>();
  for (const raw of assets) {
    const name = (raw as { name?: unknown } | null | undefined)?.name;
    if (typeof name !== "string") continue;
    const target = doclingModelTarget(name);
    if (!target || found.has(target)) continue;
    const size = Number((raw as { size?: unknown }).size);
    found.set(target, { name, target, size: Number.isFinite(size) && size > 0 ? size : 0 });
  }

  return [...found.values()].sort((a, b) => targetOrder(a.target) - targetOrder(b.target));
}

/** 下载计划里的一项 */
export interface DoclingModelPlanItem extends DoclingModelAsset {
  /** 已存在且大小一致，本次跳过 */
  skip: boolean;
}

export interface DoclingModelPlan {
  items: DoclingModelPlanItem[];
  /** 清单里所有文件的总字节（含跳过的；体积未知的按 0 计） */
  totalBytes: number;
  /** 已存在、本次跳过的字节 */
  skippedBytes: number;
  /** 本次还需要下载的字节 */
  pendingBytes: number;
  /** 本次还需要下载的文件数 */
  pendingCount: number;
}

/**
 * 排下载计划：逐个判断「已存在且大小一致」，已就绪的跳过（重装 / 断点续传只补缺的），
 * 同时累加总字节与待下载字节，供进度条算百分比。
 */
export function planModelDownloads(
  assets: readonly DoclingModelAsset[],
  isPresent: (target: string, size: number) => boolean,
): DoclingModelPlan {
  const items: DoclingModelPlanItem[] = assets.map((asset) => ({
    ...asset,
    skip: isPresent(asset.target, asset.size),
  }));

  let totalBytes = 0;
  let skippedBytes = 0;
  let pendingBytes = 0;
  let pendingCount = 0;
  for (const item of items) {
    totalBytes += item.size;
    if (item.skip) {
      skippedBytes += item.size;
    } else {
      pendingBytes += item.size;
      pendingCount += 1;
    }
  }

  return { items, totalBytes, skippedBytes, pendingBytes, pendingCount };
}

/** `<可执行文件目录>/.models`（Windows 分隔符交给 joinPath 统一） */
export function doclingModelsDir(workingDir: string): string {
  return joinPath(workingDir, DOCLING_MODELS_DIR);
}

/** 标志文件绝对路径：存在即视为「有 PDF 模型」 */
export function doclingLayoutModelPath(workingDir: string): string {
  return joinPath(doclingModelsDir(workingDir), DOCLING_LAYOUT_MODEL);
}

/** 模型资产的下载地址（只有一个官方源：模型体积大，没有可用的镜像） */
export function doclingModelUrl(asset: string): string {
  return `${DOCLING_MODELS_RELEASE_BASE}/${asset}`;
}
