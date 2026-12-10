/**
 * 「整体配色方案」的文件存储：一个方案一个 JSON 文件。
 *
 * 为什么不用 data.json 里的数组：Obsidian 的 `saveData()` 是**整文件覆盖**，
 * 而插件在「改任意设置 / 启动检查更新 / 保存方案」时都会重写 data.json。
 * 两台机器同步同一个 vault 时，后写的一方会把前一台刚同步进来的数组整个抹掉 ——
 * 实际发生过的现象就是「A 机器存的配色，B 机器同步后完全没有」。
 *
 * 拆成一个方案一个文件后：
 * - 两边各存各的方案 → 两个不同文件 → 同步后都在；
 * - data.json 的频繁重写不再影响方案；
 * - 文件可读、可手动备份 / 分享（就是一份 `settings: {…}` 快照）。
 *
 * 目录：`<vault>/.obsidian/plugins/<插件id>/style-schemes/`
 */
import { normalizeSchemes, type StyleScheme } from "./schemes";

/** 只依赖用到的几个方法，方便单测注入内存实现 */
export interface SchemeFileAdapter {
  exists(path: string): Promise<boolean>;
  list(path: string): Promise<{ files: string[]; folders: string[] }>;
  mkdir?(path: string): Promise<void>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export const SCHEME_DIR_NAME = "style-schemes";

export class SchemeFileStore {
  constructor(
    private readonly adapter: SchemeFileAdapter,
    private readonly dir: string,
  ) {}

  get directory(): string {
    return this.dir;
  }

  private pathFor(id: string): string {
    return `${this.dir}/${id}.json`;
  }

  /** 读目录下所有方案；坏文件跳过，不让一条脏数据拖垮整个列表 */
  async list(): Promise<StyleScheme[]> {
    try {
      if (!(await this.adapter.exists(this.dir))) return [];
      const { files } = await this.adapter.list(this.dir);
      const schemes: StyleScheme[] = [];
      for (const path of files) {
        if (!path.endsWith(".json")) continue;
        // id 以文件名为准：保证「删除」按 id 拼出来的路径一定能命中，
        // 也避免文件内容里的 id 指向别的方案
        const id = path.slice(this.dir.length + 1, -".json".length);
        if (!id || id.includes("/")) continue;
        try {
          const raw: unknown = JSON.parse(await this.adapter.read(path));
          const [scheme] = normalizeSchemes([{ ...(raw as object), id }]);
          if (scheme) schemes.push(scheme);
        } catch (error) {
          console.warn(`[obplugin] 配色方案文件损坏，已跳过：${path}`, error);
        }
      }
      // 按创建时间排序，新建的排在后面（下拉里也按这个顺序追加）
      return schemes.sort((a, b) => a.createdAt - b.createdAt);
    } catch (error) {
      console.warn("[obplugin] 读取配色方案目录失败", error);
      return [];
    }
  }

  async write(scheme: StyleScheme): Promise<void> {
    await this.ensureDir();
    const payload = {
      id: scheme.id,
      name: scheme.name,
      createdAt: scheme.createdAt,
      values: scheme.values,
    };
    await this.adapter.write(this.pathFor(scheme.id), JSON.stringify(payload, null, 2));
  }

  async remove(id: string): Promise<void> {
    const path = this.pathFor(id);
    try {
      if (await this.adapter.exists(path)) await this.adapter.remove(path);
    } catch (error) {
      console.warn(`[obplugin] 删除配色方案文件失败：${path}`, error);
    }
  }

  /** 把旧版存在 data.json 里的方案搬成文件，返回搬迁条数 */
  async migrate(legacy: readonly StyleScheme[]): Promise<number> {
    if (!legacy.length) return 0;
    let count = 0;
    for (const scheme of legacy) {
      try {
        await this.write(scheme);
        count += 1;
      } catch (error) {
        console.warn(`[obplugin] 迁移配色方案失败：${scheme.name}`, error);
      }
    }
    return count;
  }

  private async ensureDir(): Promise<void> {
    if (await this.adapter.exists(this.dir)) return;
    if (this.adapter.mkdir) await this.adapter.mkdir(this.dir);
  }
}
