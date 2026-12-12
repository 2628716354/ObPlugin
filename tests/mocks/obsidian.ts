/**
 * Obsidian 运行时替身（仅测试用）。
 * 只实现被测代码实际用到的成员，避免测试依赖 Electron / Obsidian 本体。
 */
import { load as loadYaml } from "js-yaml";

export interface RequestUrlOptions {
  url: string;
  [key: string]: unknown;
}

export type RequestUrlImpl = (options: RequestUrlOptions) => Promise<unknown>;

let requestUrlImpl: RequestUrlImpl = () => {
  throw new Error("requestUrl 未设置 mock，请在测试里调用 setRequestUrl");
};

/** 测试里替换 requestUrl 的实际实现 */
export function setRequestUrl(fn: RequestUrlImpl): void {
  requestUrlImpl = fn;
}

export async function requestUrl(options: RequestUrlOptions): Promise<unknown> {
  return requestUrlImpl(options);
}

export class Notice {
  constructor(
    public message?: string,
    public duration?: number,
  ) {}
  hide(): void {}
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\/+|\/+$/g, "");
}

/** 图标设置：Node 下没有 DOM，测试里只关心不抛错 */
export function setIcon(el: unknown, icon: string): void {
  void el;
  void icon;
}

/**
 * 宿主提供的 YAML 解析（src 里已不再打包 js-yaml，测试用 devDependency 顶替）。
 * 解析失败时抛错，与 Obsidian 行为一致。
 */
export function parseYaml(yaml: string): unknown {
  return loadYaml(yaml);
}

export class App {}
export class Plugin {}
export class TFile {}
export class TFolder {}
export class Setting {}

export class PluginSettingTab {
  containerEl = {
    empty(): void {},
    createDiv(): Record<string, unknown> {
      return {};
    },
  };
  constructor(
    public app?: App,
    public plugin?: Plugin,
  ) {}
}
