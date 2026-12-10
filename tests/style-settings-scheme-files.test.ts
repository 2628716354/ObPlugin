/**
 * 「整体配色方案」文件存储测试。
 *
 * 背景：方案以前存在 data.json 的数组里，而 `saveData()` 是整文件覆盖，
 * 两台机器同步同一个 vault 时后写的一方会抹掉另一台的方案。改为一个方案一个文件。
 */
import { describe, expect, it } from "vitest";
import { SchemeFileStore, type SchemeFileAdapter } from "../src/features/style-settings/core/scheme-files";
import type { StyleScheme } from "../src/features/style-settings/core/schemes";

const DIR = ".obsidian/plugins/obplugin/style-schemes";

/** 内存版 adapter，行为对齐 Obsidian 的 DataAdapter（list 返回完整路径） */
function memoryAdapter(): SchemeFileAdapter & { dump(): Record<string, string> } {
  const files = new Map<string, string>();
  return {
    async exists(path) {
      if (files.has(path)) return true;
      const prefix = `${path}/`;
      return [...files.keys()].some((key) => key.startsWith(prefix));
    },
    async list(path) {
      const prefix = `${path}/`;
      return {
        files: [...files.keys()].filter((key) => key.startsWith(prefix)),
        folders: [],
      };
    },
    async mkdir() {
      /* 内存实现不需要真的建目录 */
    },
    async read(path) {
      const content = files.get(path);
      if (content === undefined) throw new Error(`ENOENT ${path}`);
      return content;
    },
    async write(path, data) {
      files.set(path, data);
    },
    async remove(path) {
      files.delete(path);
    },
    dump() {
      return Object.fromEntries(files);
    },
  };
}

function scheme(id: string, name: string, createdAt = 1): StyleScheme {
  return { id, name, createdAt, values: { "blue-topaz-theme@@accent": "#ff6b6b" } };
}

describe("SchemeFileStore", () => {
  it("目录不存在时返回空列表，写入后自动建立目录", async () => {
    const adapter = memoryAdapter();
    const store = new SchemeFileStore(adapter, DIR);

    expect(await store.list()).toEqual([]);

    await store.write(scheme("a1", "我的配色"));
    const paths = Object.keys(adapter.dump());
    expect(paths).toEqual([`${DIR}/a1.json`]);
    expect(JSON.parse(adapter.dump()[paths[0]])).toMatchObject({
      id: "a1",
      name: "我的配色",
    });
  });

  it("两地各存一个方案 → 两个文件，list 合并后都在", async () => {
    const adapter = memoryAdapter();
    const store = new SchemeFileStore(adapter, DIR);

    // 模拟另一台电脑同步过来的文件 + 本机新存的方案
    await store.write(scheme("from-pc-b", "B 机配色", 2));
    await store.write(scheme("from-pc-a", "A 机配色", 1));

    const listed = await store.list();
    expect(listed.map((item) => item.name)).toEqual(["A 机配色", "B 机配色"]);
  });

  it("删除方案只删对应文件，不影响其它方案", async () => {
    const adapter = memoryAdapter();
    const store = new SchemeFileStore(adapter, DIR);
    await store.write(scheme("keep", "保留"));
    await store.write(scheme("drop", "删除"));

    await store.remove("drop");

    const listed = await store.list();
    expect(listed.map((item) => item.id)).toEqual(["keep"]);
  });

  it("坏文件 / 非法 id / 空 values 会被跳过，不拖垮整个列表", async () => {
    const adapter = memoryAdapter();
    const store = new SchemeFileStore(adapter, DIR);
    await store.write(scheme("good", "正常"));

    await adapter.write(`${DIR}/broken.json`, "{ not json");
    await adapter.write(
      `${DIR}/empty.json`,
      JSON.stringify({ id: "empty", name: "没有值", values: {} }),
    );
    await adapter.write(
      `${DIR}/bad-id.json`,
      JSON.stringify({ id: "../../etc", name: "坏 id", values: { "a@@b": 1 } }),
    );
    await adapter.write(`${DIR}/readme.txt`, "忽略非 json");

    const listed = await store.list();
    // id 以文件名为准（内容里的 id 不可信），否则「删除」会拼出目录外的路径
    expect(listed.map((item) => item.id)).toEqual(["bad-id", "good"]);
  });

  it("migrate 把 data.json 里的旧方案落成文件并返回条数", async () => {
    const adapter = memoryAdapter();
    const store = new SchemeFileStore(adapter, DIR);

    const count = await store.migrate([scheme("old1", "旧方案一"), scheme("old2", "旧方案二")]);

    expect(count).toBe(2);
    expect((await store.list()).map((item) => item.id)).toEqual(["old1", "old2"]);
    expect(await store.migrate([])).toBe(0);
  });
});
