/**
 * 右键菜单贡献点：一处实现「什么时候显示、怎么去重、跟在谁后面回收」。
 *
 * 去重必须打在同一份 `Menu` 对象上：插件热重载 / 自更新残留的旧实例与新实例拿到的是同一个
 * 菜单对象，而各自模块作用域里的变量互相看不见。**不要读 `menu.items` 里的标题判断**
 * （Obsidian 内部结构取不到 item 标题，等于没去重）。
 */
import type { Menu, TAbstractFile } from "obsidian";
import type { HostScope } from "./scope";

/** 菜单对象上的去重标记键；同一份菜单可挂多个贡献点，按 id 区分 */
const CLAIM_KEY = "__obpluginMenuClaims";

/**
 * 占位：同一份菜单里同一个 id 只允许挂一条。
 * 返回 true 表示这次抢到了，可以继续 addItem。
 */
export function claimMenuItem(menu: Menu, id: string): boolean {
  const target = menu as unknown as Record<string, Set<string> | undefined>;
  const claimed = target[CLAIM_KEY] ?? new Set<string>();
  target[CLAIM_KEY] = claimed;
  if (claimed.has(id)) return false;
  claimed.add(id);
  return true;
}

export interface FileMenuContribution {
  /** 稳定 id：同一份菜单里同一个 id 只挂一条 */
  id: string;
  /** 标题：传函数则每次打开菜单时求值（改名 / 隐藏立即生效） */
  title: string | (() => string);
  /** 图标：同上 */
  icon?: string | (() => string);
  /** 是否对当前文件显示；返回 false 时不挂，也不占用 id */
  match(file: TAbstractFile): boolean;
  run(file: TAbstractFile): void;
}

/** 传值或取值函数都支持：能力台账要按当前偏好实时解析标题与图标 */
function resolve(value: string | (() => string) | undefined): string {
  if (!value) return "";
  return typeof value === "function" ? value() : value;
}

export function contributeFileMenuItem(
  scope: HostScope,
  contribution: FileMenuContribution,
): void {
  scope.onWorkspace("file-menu", (menu, file) => {
    if (!contribution.match(file)) return;
    if (!claimMenuItem(menu, contribution.id)) return;
    menu.addItem((item) => {
      item.setTitle(resolve(contribution.title));
      const icon = resolve(contribution.icon);
      if (icon) item.setIcon(icon);
      item.onClick(() => contribution.run(file));
    });
  });
}
