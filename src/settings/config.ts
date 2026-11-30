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

/** 同名文件处理：overwrite 直接覆盖，rename 自动加 (1)、(2) */
export type ConflictMode = "overwrite" | "rename";

/** 结构版本；结构变更时 +1，并在 normalizeSettings 里补迁移分支 */
export const SETTINGS_SCHEMA_VERSION = 2;

export interface ExportModuleSettings {
  /** 默认导出目录（Vault 内相对路径或桌面端绝对路径），留空表示每次弹系统另存为 */
  folder: string;
  /** 目录中存在同名文件时的处理方式 */
  conflictMode: ConflictMode;
}

export interface ObPluginSettings {
  schemaVersion: number;
  /** 插件级：启动时自动检查新版本 */
  autoCheckUpdates: boolean;
  /** 插件级：上次检查更新的时间戳（成功或失败都记，避免启动风暴） */
  lastCheckAt: number;
  /** 「导出」工具模块的配置 */
  exportModule: ExportModuleSettings;
}

export const DEFAULT_SETTINGS: ObPluginSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  autoCheckUpdates: true,
  lastCheckAt: 0,
  exportModule: {
    folder: "",
    conflictMode: "overwrite",
  },
};

export interface UpdateCheckResult {
  state: "latest" | "update" | "error";
  latest?: string;
  message?: string;
}

type Dict = Record<string, unknown>;

function record(value: unknown): Dict {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Dict)
    : {};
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

/**
 * 把磁盘数据规整成当前设置结构：深合并默认值 + 字段类型校验 + 旧版迁移。
 * 无论 data.json 损坏、缺字段还是旧结构，返回值都是完整可用的 ObPluginSettings。
 */
export function normalizeSettings(raw: unknown): ObPluginSettings {
  const data = record(raw);
  const module_ = record(data.exportModule);

  // 旧版扁平字段作为兜底；新版优先读命名空间内字段
  const folder = string(module_.folder ?? data.exportFolder, DEFAULT_SETTINGS.exportModule.folder);
  const conflict = conflictMode(module_.conflictMode ?? data.conflictMode);

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    autoCheckUpdates: bool(data.autoCheckUpdates, DEFAULT_SETTINGS.autoCheckUpdates),
    lastCheckAt: number(data.lastCheckAt, DEFAULT_SETTINGS.lastCheckAt),
    exportModule: { folder, conflictMode: conflict },
  };
}
