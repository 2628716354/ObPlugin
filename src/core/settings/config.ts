/**
 * 设置结构与迁移。
 *
 * 设计约定：**每个工具模块一个命名空间**。未来新增工具卡片时，在 ObPluginSettings
 * 上挂一个 `xxxModule` 字段，并在 normalizeSettings 里补一段默认值合并即可；
 * 顶层只放插件级配置（自动检查更新等）。
 *
 * normalizeSettings 同时负责旧 data.json 的迁移：旧版是扁平字段
 * （exportFolder / conflictMode），这里把它们兜底读进 exportModule，
 * 写出时统一为当前结构，用户无需手动改配置。
 */
import {
  defaultSlashCommandPrefs,
  normalizeSlashCommandPrefs,
  type SlashCommandPrefs,
} from "../../features/wiki/logic/slash";
import { PROVIDER_DEFAULTS, type LLMMode, type ProviderId } from "../../features/wiki/llm/types";
import {
  LLM_PRESETS,
  inferPreset,
  isPreset,
  type LLMPreset,
} from "../../features/wiki/llm/presets";
import {
  normalizeSchemes,
  sanitizeSettingValues,
  type StyleScheme,
} from "../../features/style-settings/core/schemes";
import { normalizeCapabilities, type CapabilityPrefs } from "../capabilities";
import { clampNumber } from "../number";
import { asRecord } from "../object";
import {
  normalizeConverterIds,
  type ConverterId,
} from "../../features/any-to-md/converters";
import { normalizeDeleteOption, type DeleteOption } from "../../features/clean-images/core";
import {
  normalizeFontSize,
  normalizeMaxLevel,
  normalizePosition,
  normalizeWidth,
  TOC_DEFAULT_FONT,
  TOC_DEFAULT_WIDTH,
  type TocPosition,
} from "../../features/floating-toc/core";
import {
  normalizeHoverSettings,
  type HoverEditorModuleSettings,
} from "../../features/hover-editor/core";
import {
  DEFAULT_PDF_SETTINGS,
  normalizePdfSettings,
  type PdfSettings,
} from "../../features/export/pdf/options";

/** 同名文件处理：overwrite 直接覆盖，rename 自动加 (1)、(2) */
export type ConflictMode = "overwrite" | "rename";

/** 结构版本；结构变更时 +1，并在 normalizeSettings 里补迁移分支 */
export const SETTINGS_SCHEMA_VERSION = 37;

export interface ExportModuleSettings {
  /** 默认导出目录（Vault 内相对路径或桌面端绝对路径），留空表示每次弹系统另存为 */
  folder: string;
  /** 导出文件名模板，留空表示用笔记名；支持 {{fileName}} / {{date}} 等变量（schema 32） */
  fileNameTemplate: string;
  /** 目录中存在同名文件时的处理方式 */
  conflictMode: ConflictMode;
  /** PDF 排版参数（页面尺寸 / 页边距 / 打印背景 / 页眉页脚）；笔记 front matter 可逐篇覆盖 */
  pdf: PdfSettings;
}

/** 单个 API 协议的接入配置 */
export interface LLMApiSettings {
  /** 接口根地址，如 https://api.openai.com/v1 或自建兼容网关 */
  baseUrl: string;
  /** API Key，仅保存在本地 data.json，不会上传 */
  apiKey: string;
  model: string;
}

/** ACP 运行时配置 */
export interface LLMAcpSettings {
  /** 运行时 agent 标识；目前仅 claude-code */
  agentId: string;
  /** 旧版手动启动命令（保留兼容，界面不再暴露） */
  command: string;
  /** 命令行参数（保留兼容） */
  args: string;
  /** 环境变量覆盖，KEY=VALUE 每行一条 */
  env: string;
  /** 单次请求超时（毫秒） */
  timeoutMs: number;
}

/** Wiki 自动打标签配置 */
export interface LLMTagSettings {
  /** ingest 时让模型自动生成标签并写入页面 frontmatter */
  enabled: boolean;
  /** 每页最多标签数 */
  max: number;
}

export interface LLMModuleSettings {
  /** 服务商预设：主界面据此展示密钥输入，并决定默认协议 / 地址 / 模型 */
  preset: LLMPreset;
  /** 各服务商独立保存的 API Key，切换预设时显示对应那一份 */
  keys: Record<LLMPreset, string>;
  /** 后端模式：api 直连 / acp 代理 */
  mode: LLMMode;
  /** 当前启用的 ACP 运行时 id，如 claude-code / deepseek-harness */
  runtimeId: string;
  /** API 直连时使用哪种协议 */
  provider: ProviderId;
  openai: LLMApiSettings;
  anthropic: LLMApiSettings;
  /** 采样温度 0~2 */
  temperature: number;
  /** 单次回复最大 token 数 */
  maxTokens: number;
  /** 发送给模型的上下文 token 预算，超出按从旧到新裁剪 */
  contextTokenBudget: number;
  /** 系统提示词 */
  systemPrompt: string;
  acp: LLMAcpSettings;
  /** Wiki 自动打标签 */
  tags: LLMTagSettings;
  /** Wiki 根目录 */
  wikiRoot: string;
  /** 斜杠命令在补全菜单里的显示与顺序 */
  slashCommands: SlashCommandPrefs;
}

/** 「样式设置」工具模块：只存用户调整过的值，配置项本身来自 CSS 里的 @settings */
export interface StyleSettingsModuleSettings {
  /** 键为 `sectionId@@settingId`（主题颜色另有 `@@light` / `@@dark` 修饰） */
  values: Record<string, string | number | boolean>;
  /** 是否已从独立 Style Settings 插件搬过数据；搬过就不再自动搬，避免用户重置后又长回来 */
  migratedFromStandalone: boolean;
  /** 用户保存的整体配色方案：每项是整套设置值快照，可从「整体配色」下拉里一键切回 */
  schemes: StyleScheme[];
  /** 「管理」栏里选的配置项排布列数（1~4，默认 1 列） */
  gridColumns: number;
}

export interface ObPluginSettings {
  schemaVersion: number;
  /** 插件级：启动时自动检查新版本 */
  autoCheckUpdates: boolean;
  /** 插件级：上次检查更新的时间戳（成功或失败都记，避免启动风暴） */
  lastCheckAt: number;
  /** 插件级：被停用的功能 id 列表；不在列表里的功能默认启用 */
  disabledFeatures: string[];  /** 插件级：功能管理菜单与设置卡片的显示顺序；未知 id 追加在末尾 */
  featureOrder: string[];
  /** 插件级：收藏的功能 id，按收藏先后排列，「收藏」页按这个顺序展示（schema 34） */
  favoriteFeatures: string[];
  /** 插件级：分类导航收成左侧一列图标（悬停显示名称），关掉则回到顶部横排文字（schema 35） */
  railNav: boolean;
  /** 插件级：各功能注册的命令 / 功能区图标的隐藏与改名（schema 20） */
  capabilities: CapabilityPrefs;
  /** 「导出」工具模块的配置 */
  exportModule: ExportModuleSettings;
  /** 「LLM 对话」工具模块的配置 */
  llm: LLMModuleSettings;
  /** 「样式设置」工具模块的配置 */
  styleSettings: StyleSettingsModuleSettings;
  /** 「AnyToMd」工具模块的配置（schema 22） */
  anyToMd: AnyToMdModuleSettings;
  /** 「表格增强」模块的全局默认（schema 25；单表覆盖写在表格下方的注释里） */
  tablePlus: TablePlusModuleSettings;
  /** 「清理附件」模块的配置（schema 27） */
  cleanImages: CleanImagesModuleSettings;
  /** 「悬浮大纲」模块的配置（schema 28） */
  floatingToc: FloatingTocModuleSettings;
  /** 「悬浮编辑器」模块的配置（schema 33） */
  hoverEditor: HoverEditorModuleSettings;
  /** 「GP复盘」模块的配置（schema 37） */
  gpReview: GpReviewModuleSettings;
}

/** 悬浮大纲的外观与默认行为（schema 28；30 起加入阅读体验相关的字段，31 去掉完整换行） */
/** GP复盘：数据源表格文件 + 目标复盘文件（均为 Vault 内 .md 相对路径） */
export interface GpReviewModuleSettings {
  dataSourcePath: string;
  targetPath: string;
}

export interface FloatingTocModuleSettings {
  /** 面板默认停在窗格左侧还是右侧 */
  position: TocPosition;
  /** 启动时是否固定展开（否则只显示一列指示条，悬停才展开文字） */
  pinned: boolean;
  /** 面板宽度（rem），10~30 */
  width: number;
  /** 只显示到第几级标题（1~6） */
  maxLevel: number;
  /** 跟随滚动时是否同时强调当前标题的上级标题 */
  highlightParent: boolean;
  /** 标题文字的大小（rem），0.6~1.0 */
  fontSize: number;
  /** 按各级标题的主题颜色 / 字重 / 字号渲染目录行 */
  headingStyle: boolean;
  /** 子级标题左侧画缩进竖线 */
  indentGuides: boolean;
  /** 只展开当前标题所在的分支，其它层级自动收起 */
  currentPathOnly: boolean;
}

/** 清理未引用附件的删除去向与排除规则（schema 27） */
export interface CleanImagesModuleSettings {
  /** 删除去向：Obsidian 回收站 / 系统回收站 / 永久删除 */
  deleteOption: DeleteOption;
  /** 排除目录，逗号或换行分隔（Vault 内相对路径） */
  excludedFolders: string;
  /** 排除目录时是否连子目录一起排除 */
  excludeSubfolders: boolean;
  /** 删除完成后是否弹窗列出被删文件 */
  logsModal: boolean;
}

export interface TablePlusModuleSettings {
  /** 是否增强阅读视图里的表格 */
  enabled: boolean;
  /** 默认斑马纹 */
  zebra: boolean;
  /** 默认紧凑行高 */
  compact: boolean;
  /** 默认三线表 */
  threeLine: boolean;
  /** 长表格滚动时表头吸顶 */
  stickyHeader: boolean;
  /** 宽表横向滚动时首列冻结 */
  freezeFirstColumn: boolean;
}

export interface AnyToMdModuleSettings {
  /** 是否在文件右键菜单里提供「转换为 Markdown」 */
  enabled: boolean;
  /** 右键转换依次尝试哪些转换器（顺序固定在 anydoc → docling，schema 23 由单选升级） */
  converters: ConverterId[];
  /** AI 打分与兜底改写（复用 Wiki 模块的服务商配置） */
  ai: AnyToMdAISettings;
}

export interface AnyToMdAISettings {
  /** 是否给每个转换结果打分：关掉则直接用第一个成功的转换结果，不消耗 token */
  enabled: boolean;
  /** 达标分数线（1~10）；达不到就换下一个转换器，全不达标交给 AI 改写得分最高的 */
  threshold: number;
}

const DEFAULT_SYSTEM_PROMPT =
  "你是 ObPlugin 内置的知识库助手，运行在 Obsidian 中。请用简体中文简洁作答，使用 Markdown。若提供了笔记内容，请优先依据笔记回答，并在必要时标注出处。";

export const DEFAULT_SETTINGS: ObPluginSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  autoCheckUpdates: true,
  lastCheckAt: 0,
  // AnyToMd、表格增强默认停用：设置卡片与右键菜单都不出现，需要时在功能管理里手动开启
  disabledFeatures: ["any-to-md", "table-plus"],
  featureOrder: [],
  favoriteFeatures: [],
  railNav: false,
  capabilities: {},
  anyToMd: {
    enabled: true,
    converters: ["anydoc", "docling"],
    ai: { enabled: true, threshold: 7 },
  },
  tablePlus: {
    enabled: true,
    zebra: false,
    compact: false,
    threeLine: false,
    stickyHeader: true,
    freezeFirstColumn: false,
  },
  cleanImages: {
    deleteOption: "obsidian-trash",
    excludedFolders: "",
    excludeSubfolders: false,
    logsModal: true,
  },
  floatingToc: {
    position: "left",
    // 默认固定：像原插件一样常驻一列目录，正文自动让开；不需要可在工具栏取消固定
    pinned: true,
    width: TOC_DEFAULT_WIDTH,
    maxLevel: 6,
    highlightParent: true,
    fontSize: TOC_DEFAULT_FONT,
    headingStyle: false,
    indentGuides: false,
    currentPathOnly: false,
  },
  hoverEditor: {
    width: 640,
    height: 460,
    mode: "source",
    pinByDefault: false,
    autoFocus: false,
    closeDelay: 300,
    maxWindows: 3,
  },
  exportModule: {
    folder: "",
    fileNameTemplate: "",
    conflictMode: "overwrite",
    pdf: { ...DEFAULT_PDF_SETTINGS },
  },
  llm: {
    preset: "deepseek",
    keys: { deepseek: "", openai: "", anthropic: "", custom: "" },
    mode: "api",
    runtimeId: "claude-code",
    provider: "openai",
    openai: {
      baseUrl: LLM_PRESETS.deepseek.baseUrl,
      apiKey: "",
      model: LLM_PRESETS.deepseek.model,
    },
    anthropic: {
      baseUrl: PROVIDER_DEFAULTS.anthropic.baseUrl,
      apiKey: "",
      model: PROVIDER_DEFAULTS.anthropic.model,
    },
    temperature: 0.7,
    maxTokens: 16384,
    contextTokenBudget: 1000000,
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    acp: {
      agentId: "claude-code",
      command: "",
      args: "",
      env: "",
      timeoutMs: 120000,
    },
    tags: {
      enabled: true,
      max: 5,
    },
    wikiRoot: "AWiki",
    slashCommands: defaultSlashCommandPrefs(),
  },
  styleSettings: {
    values: {},
    migratedFromStandalone: false,
    schemes: [],
    gridColumns: 1,
  },
  gpReview: {
    dataSourcePath: "",
    targetPath: "",
  },
};

export interface UpdateCheckResult {
  state: "latest" | "update" | "error";
  latest?: string;
  message?: string;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function number(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function string(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function conflictMode(value: unknown): ConflictMode {
  return value === "rename" ? "rename" : "overwrite";
}

function providerId(value: unknown): ProviderId {
  return value === "anthropic" ? "anthropic" : "openai";
}

function llmMode(value: unknown): LLMMode {
  return value === "acp" ? "acp" : "api";
}

function apiSettings(value: unknown, defaults: LLMApiSettings): LLMApiSettings {
  const data = asRecord(value);
  return {
    baseUrl: string(data.baseUrl, defaults.baseUrl),
    apiKey: string(data.apiKey, defaults.apiKey),
    model: string(data.model, defaults.model),
  };
}

function acpSettings(value: unknown): LLMAcpSettings {
  const defaults = DEFAULT_SETTINGS.llm.acp;
  const data = asRecord(value);
  return {
    agentId: string(data.agentId, defaults.agentId),
    command: string(data.command, defaults.command),
    args: string(data.args, defaults.args),
    env: string(data.env, defaults.env),
    timeoutMs: clampNumber(data.timeoutMs, {
      fallback: defaults.timeoutMs,
      min: 1000,
      max: 600000,
      round: true,
    }),
  };
}

function tagSettings(value: unknown): LLMTagSettings {
  const defaults = DEFAULT_SETTINGS.llm.tags;
  const data = asRecord(value);
  return {
    enabled: bool(data.enabled, defaults.enabled),
    max: clampNumber(data.max, { fallback: defaults.max, min: 1, max: 20, round: true }),
  };
}

/**
 * 样式设置值只接受标量；具体键是否仍存在由功能侧的 CSS 解析结果决定。
 *
 * 键格式固定为 `sectionId@@settingId`（与上游 Style Settings 一致，
 * 主题颜色另加 `@@light` / `@@dark` 修饰）。v1.35.0 曾用 `config/setting/theme`
 * 结构存过一批自研实现的值，那批键在新实现里读不到，这里直接丢掉。
 */
function styleSettings(value: unknown): StyleSettingsModuleSettings {
  const data = asRecord(value);
  const rawColumns = number(data.gridColumns, DEFAULT_SETTINGS.styleSettings.gridColumns);
  return {
    values: sanitizeSettingValues(data.values),
    migratedFromStandalone: data.migratedFromStandalone === true,
    schemes: normalizeSchemes(data.schemes),
    gridColumns: Math.min(4, Math.max(1, Math.round(rawColumns))),
  };
}

/** 规整停用列表：只保留非空字符串并去重 */
export function normalizeDisabledFeatures(value: unknown): string[] {
  const input = Array.isArray(value) ? value : [];
  const result: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || result.includes(id)) continue;
    result.push(id);
  }
  return result;
}

/**
 * schema 24：AnyToMd 改为默认停用。
 * schema 26：表格增强改为默认停用（实时预览的表格部件还没做稳，需要时在功能管理里手动开启）。
 * 老配置升级时各补进停用列表一次（之后用户手动开启就会持久保留，不会每次启动又被关掉）。
 */
function migratedDisabledFeatures(schemaVersion: unknown, value: unknown): string[] {
  const list = normalizeDisabledFeatures(value);
  const version = number(schemaVersion, 0);
  if (version < 24 && !list.includes("any-to-md")) list.push("any-to-md");
  if (version < 26 && !list.includes("table-plus")) list.push("table-plus");
  return list;
}

/** 规整功能顺序：只保留非空字符串并去重；未知 id 会在展示时追加到末尾 */
export function normalizeFeatureOrder(value: unknown): string[] {
  const input = Array.isArray(value) ? value : [];
  const result: string[] = [];
  for (const item of input) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (id && !result.includes(id)) result.push(id);
  }
  return result;
}

/** 功能是否启用；未出现在停用列表里即为启用 */
export function isFeatureEnabled(settings: ObPluginSettings, id: string): boolean {
  return !settings.disabledFeatures.includes(id);
}

/** 按保存的顺序排列功能；未在顺序里的功能保持原有相对次序追加在末尾 */
export function orderFeatures<T extends { id: string }>(features: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, index) => [id, index] as const));
  const fallback = Number.MAX_SAFE_INTEGER;
  return features
    .map((feature, index) => ({ feature, index }))
    .sort((a, b) => {
      const left = rank.get(a.feature.id) ?? fallback;
      const right = rank.get(b.feature.id) ?? fallback;
      return left === right ? a.index - b.index : left - right;
    })
    .map(({ feature }) => feature);
}

/** schema 8 之前上下文预算默认写死 32k；升级时把该默认值换成当前模型的实际容量 */
function migratedContextBudget(schemaVersion: unknown, value: unknown): unknown {
  if (number(schemaVersion, 0) < 8 && number(value, -1) === 32000) {
    return DEFAULT_SETTINGS.llm.contextTokenBudget;
  }
  return value;
}

/**
 * 最大回复 token：schema 36 把旧默认 4096 提高到 16384（长页改写 / ingest 输出
 * JSON 常被 4096~8192 截断）。老配置里仍是旧默认 4096 的自动跟进，自定义值保留。
 */
function migratedMaxTokens(schemaVersion: unknown, value: unknown): unknown {
  if (number(schemaVersion, 0) < 36 && number(value, -1) === 4096) {
    return DEFAULT_SETTINGS.llm.maxTokens;
  }
  return value;
}

/**
 * 把磁盘数据规整成当前设置结构：深合并默认值 + 字段类型校验 + 旧版迁移。
 * 无论 data.json 损坏、缺字段还是旧结构，返回值都是完整可用的 ObPluginSettings。
 */
export function normalizeSettings(raw: unknown): ObPluginSettings {
  const data = asRecord(raw);
  const module_ = asRecord(data.exportModule);
  const llm = asRecord(data.llm);

  // 旧版扁平字段作为兜底；新版优先读命名空间内字段
  const folder = string(module_.folder ?? data.exportFolder, DEFAULT_SETTINGS.exportModule.folder);
  const fileNameTemplate = string(module_.fileNameTemplate, "").trim();
  const conflict = conflictMode(module_.conflictMode ?? data.conflictMode);

  // 先算出两套协议配置，再推断预设：旧配置没有 preset 时按 baseUrl 自动识别
  const provider = providerId(llm.provider);
  const openai = apiSettings(llm.openai, DEFAULT_SETTINGS.llm.openai);
  const anthropic = apiSettings(llm.anthropic, DEFAULT_SETTINGS.llm.anthropic);
  const activeBaseUrl = provider === "anthropic" ? anthropic.baseUrl : openai.baseUrl;
  const preset: LLMPreset = isPreset(llm.preset)
    ? llm.preset
    : inferPreset(provider, activeBaseUrl);

  // 每个服务商独立保存密钥；旧配置没有 keys 时，把当前协议的密钥迁到当前预设下
  const rawKeys = asRecord(llm.keys);
  const hasKeys = Object.keys(rawKeys).length > 0;
  const keys: Record<LLMPreset, string> = {
    deepseek: string(rawKeys.deepseek, ""),
    openai: string(rawKeys.openai, ""),
    anthropic: string(rawKeys.anthropic, ""),
    custom: string(rawKeys.custom, ""),
  };
  if (!hasKeys) {
    const legacyKey = preset === "anthropic" ? anthropic.apiKey : openai.apiKey;
    if (legacyKey.trim()) keys[preset] = legacyKey.trim();
  }

  // 当前生效协议的 apiKey 始终与预设密钥同步：对话与连接测试只读 apiKey
  if (preset === "anthropic") {
    anthropic.apiKey = keys.anthropic;
  } else if (preset === "deepseek" || preset === "openai") {
    openai.apiKey = keys[preset];
  } else {
    (provider === "anthropic" ? anthropic : openai).apiKey = keys.custom;
  }

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    autoCheckUpdates: bool(data.autoCheckUpdates, DEFAULT_SETTINGS.autoCheckUpdates),
    lastCheckAt: number(data.lastCheckAt, DEFAULT_SETTINGS.lastCheckAt),
    disabledFeatures: migratedDisabledFeatures(data.schemaVersion, data.disabledFeatures),
    featureOrder: normalizeFeatureOrder(data.featureOrder),
    favoriteFeatures: normalizeFeatureOrder(data.favoriteFeatures),
    railNav: bool(data.railNav, DEFAULT_SETTINGS.railNav),
    capabilities: normalizeCapabilities(data.capabilities),
    exportModule: {
      folder,
      fileNameTemplate,
      conflictMode: conflict,
      pdf: normalizePdfSettings(module_.pdf),
    },
    llm: {
      preset,
      keys,
      mode: llmMode(llm.mode),
      runtimeId: string(llm.runtimeId, string(asRecord(llm.acp).agentId, "claude-code")),
      provider,
      openai,
      anthropic,
      temperature: clampNumber(llm.temperature, {
        fallback: DEFAULT_SETTINGS.llm.temperature,
        min: 0,
        max: 2,
      }),
      maxTokens: clampNumber(migratedMaxTokens(data.schemaVersion, llm.maxTokens), {
        fallback: DEFAULT_SETTINGS.llm.maxTokens,
        min: 1,
        max: 131072,
        round: true,
      }),
      contextTokenBudget: clampNumber(migratedContextBudget(data.schemaVersion, llm.contextTokenBudget), {
        fallback: DEFAULT_SETTINGS.llm.contextTokenBudget,
        min: 1000,
        max: 1000000,
        round: true,
      }),
      systemPrompt: string(llm.systemPrompt, DEFAULT_SETTINGS.llm.systemPrompt),
      acp: acpSettings(llm.acp),
      tags: tagSettings(llm.tags),
      wikiRoot: string(llm.wikiRoot, DEFAULT_SETTINGS.llm.wikiRoot),
      slashCommands: normalizeSlashCommandPrefs(llm.slashCommands),
    },
    styleSettings: styleSettings(data.styleSettings),
    anyToMd: anyToMdSettings(data.anyToMd),
    tablePlus: tablePlusSettings(data.tablePlus),
    cleanImages: cleanImagesSettings(data.cleanImages),
    floatingToc: floatingTocSettings(data.floatingToc, data.schemaVersion),
    hoverEditor: hoverEditorSettings(data.hoverEditor),
    gpReview: gpReviewSettings(data.gpReview),
  };
}

/** GP复盘（schema 37）：整块新命名空间，缺字段回落默认空路径 */
function gpReviewSettings(value: unknown): GpReviewModuleSettings {
  const data = asRecord(value);
  return {
    dataSourcePath: string(data.dataSourcePath, "").trim(),
    targetPath: string(data.targetPath, "").trim(),
  };
}

/**
 * 悬浮编辑器（schema 33）：整块新命名空间，缺字段一律回落到默认值。
 * 尺寸 / 延迟 / 窗口数都做范围收敛，避免手改 data.json 写出离谱窗口。
 */
function hoverEditorSettings(value: unknown): HoverEditorModuleSettings {
  return normalizeHoverSettings(value);
}

/**
 * 悬浮大纲：缺字段回落到默认值（schema 28 新增，老 data.json 无需显式迁移）。
 * schema 29 起默认固定展开，升级时没单独设置过 `pinned` 的老数据直接呈现完整目录。
 * schema 30 新增字号 / 标题样式 / 缩进竖线 / 只展开当前分支；31 去掉了没被用起来的完整换行，
 * 老数据里的 `wrapTitles` 直接丢弃。
 */
function floatingTocSettings(
  value: unknown,
  schemaVersion: unknown,
): FloatingTocModuleSettings {
  const data = asRecord(value);
  const defaults = DEFAULT_SETTINGS.floatingToc;
  const version = number(schemaVersion, 0);
  return {
    position: normalizePosition(data.position),
    pinned: version < 29 ? true : bool(data.pinned, defaults.pinned),
    width: normalizeWidth(data.width),
    maxLevel: normalizeMaxLevel(data.maxLevel),
    highlightParent: bool(data.highlightParent, defaults.highlightParent),
    fontSize: normalizeFontSize(data.fontSize),
    headingStyle: bool(data.headingStyle, defaults.headingStyle),
    indentGuides: bool(data.indentGuides, defaults.indentGuides),
    currentPathOnly: bool(data.currentPathOnly, defaults.currentPathOnly),
  };
}

/** 清理附件：缺字段回落到默认值（schema 27 新增，老 data.json 无需显式迁移） */
function cleanImagesSettings(value: unknown): CleanImagesModuleSettings {
  const data = asRecord(value);
  const defaults = DEFAULT_SETTINGS.cleanImages;
  return {
    deleteOption: normalizeDeleteOption(data.deleteOption),
    excludedFolders: string(data.excludedFolders, defaults.excludedFolders),
    excludeSubfolders: bool(data.excludeSubfolders, defaults.excludeSubfolders),
    logsModal: bool(data.logsModal, defaults.logsModal),
  };
}

/** 表格增强：缺字段回落到默认值（schema 25 新增，老 data.json 无需显式迁移） */
function tablePlusSettings(value: unknown): TablePlusModuleSettings {
  const data = asRecord(value);
  const defaults = DEFAULT_SETTINGS.tablePlus;
  return {
    enabled: bool(data.enabled, defaults.enabled),
    zebra: bool(data.zebra, defaults.zebra),
    compact: bool(data.compact, defaults.compact),
    threeLine: bool(data.threeLine, defaults.threeLine),
    stickyHeader: bool(data.stickyHeader, defaults.stickyHeader),
    freezeFirstColumn: bool(data.freezeFirstColumn, defaults.freezeFirstColumn),
  };
}

/**
 * AnyToMd 配置：schema 23 之前是单选 `converter`，这里把它读成只有一个元素的列表；
 * 勾选列表交给 `normalizeConverterIds` 去重并按固定顺序排好。
 */
function anyToMdSettings(value: unknown): AnyToMdModuleSettings {
  const data = asRecord(value);
  const legacy = typeof data.converter === "string" ? [data.converter] : [];
  const rawConverters = Array.isArray(data.converters) ? data.converters : legacy;
  const ai = asRecord(data.ai);
  return {
    enabled: bool(data.enabled, true),
    // 一格都没填（全新安装 / 手改坏了）时按默认全选；只要有一项就按该项走
    converters:
      rawConverters.length > 0
        ? normalizeConverterIds(rawConverters)
        : [...DEFAULT_SETTINGS.anyToMd.converters],
    ai: {
      enabled: bool(ai.enabled, DEFAULT_SETTINGS.anyToMd.ai.enabled),
      threshold: clampNumber(ai.threshold, {
        fallback: DEFAULT_SETTINGS.anyToMd.ai.threshold,
        min: 1,
        max: 10,
        round: true,
      }),
    },
  };
}
