/** 设置模块对外入口：保持 main.ts 的 `import ... from "./settings"` 不变 */
export {
  DEFAULT_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  isFeatureEnabled,
  normalizeFeatureOrder,
  normalizeSettings,
  orderFeatures,
} from "./config";
export type {
  ConflictMode,
  ExportModuleSettings,
  LLMAcpSettings,
  LLMApiSettings,
  LLMModuleSettings,
  ObPluginSettings,
  UpdateCheckResult,
} from "./config";
export {
  fetchLatestVersion,
  compareVersion,
  versionUpdateState,
  isZeroLineMigration,
} from "./update";
export type { VersionUpdateState } from "./update";
export { ObPluginSettingTab } from "./tab";
