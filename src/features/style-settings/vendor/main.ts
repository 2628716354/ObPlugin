/**
 * 上游 `src/main.ts` 的宿主类型契约。
 *
 * 原实现里 `main.ts` 既是插件本体（`extends Plugin`），又是所有子模块引用的类型来源。
 * 移植进 ObPlugin 后，插件本体的生命周期由 `FeatureModule` 接管，真正的实现在
 * `../runtime.ts`（`StyleSettingsRuntime`）；这里只保留上游代码依赖的最小契约，
 * 使 vendor 内的文件保持上游写法（`plugin.app` / `plugin.settingsManager` …）。
 *
 * 注意：所有引用处必须写 `import type`，否则 esbuild 会为纯类型模块生成运行时导入。
 */
import type { App, Component } from "obsidian";
import type { CSSSettingsManager, SettingValue } from "./SettingsManager";
import type { ParsedCSSSettings } from "./SettingHandlers";
import type { ErrorList } from "./Utils";

/** `CSSSettingsTab`（设置页）/ `SettingsView`（侧边栏）/ 面板弹窗 的共同接口 */
export interface StyleSettingsPanel {
	settingsMarkup: unknown;
	rerender(): void;
	setSettings(settings: ParsedCSSSettings[], errorList: ErrorList): void;
	display(): void;
}

/** `getCSSVar` 的三态取值（用于 color-gradient 端点回退） */
export interface CSSVarValues {
	light: string;
	dark: string;
	current: string;
}

export default interface CSSSettingsPlugin {
	app: App;
	settingsManager: CSSSettingsManager;
	settingsTab: StyleSettingsPanel;
	getCSSVar(id: string): CSSVarValues;
	addChild<T extends Component>(component: T): T;
	removeChild<T extends Component>(component: T): T;
	loadData(): Promise<Record<string, SettingValue> | null>;
	saveData(data: Record<string, SettingValue>): Promise<void>;
}
