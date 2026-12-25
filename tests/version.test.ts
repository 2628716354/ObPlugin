import { describe, expect, it } from "vitest";
import { compareVersion, fetchLatestVersion, isZeroLineMigration, versionUpdateState } from "../src/core/settings/update";
import { setRequestUrl } from "./mocks/obsidian";

type SourceName = "jsdelivr" | "giteeRaw" | "giteeApi" | "github";

/** 让四个版本源返回指定版本；null 表示该源返回 500 */
function mockSources(overrides: Partial<Record<SourceName, string | null>> = {}): void {
  const versions: Record<SourceName, string | null> = {
    jsdelivr: "1.10.0",
    giteeRaw: "1.10.0",
    giteeApi: "1.10.0",
    github: "1.10.0",
    ...overrides,
  };

  setRequestUrl(async ({ url }) => {
    if (url.includes("cdn.jsdelivr.net")) {
      return versions.jsdelivr === null
        ? { status: 500, json: {} }
        : { status: 200, json: { version: versions.jsdelivr } };
    }
    if (url.includes("gitee.com") && url.includes("/raw/")) {
      return versions.giteeRaw === null
        ? { status: 500, json: {} }
        : { status: 200, json: { version: versions.giteeRaw } };
    }
    if (url.includes("gitee.com/api/v5")) {
      if (versions.giteeApi === null) return { status: 500, json: {} };
      const content = Buffer.from(JSON.stringify({ version: versions.giteeApi })).toString("base64");
      return { status: 200, json: { encoding: "base64", content } };
    }
    if (url.includes("api.github.com")) {
      return versions.github === null
        ? { status: 500, json: {} }
        : { status: 200, json: { tag_name: `v${versions.github}` } };
    }
    throw new Error(`未预期的 URL：${url}`);
  });
}

describe("compareVersion", () => {
  it("按数字段比较，而不是字符串字典序", () => {
    expect(compareVersion("1.10.0", "1.9.6")).toBeGreaterThan(0);
    expect(compareVersion("1.9.6", "1.10.0")).toBeLessThan(0);
    expect(compareVersion("2.0.0", "1.99.99")).toBeGreaterThan(0);
  });

  it("相同版本与不同位数视为相等", () => {
    expect(compareVersion("1.9.6", "1.9.6")).toBe(0);
    expect(compareVersion("1.9.6", "1.9.6.0")).toBe(0);
    expect(compareVersion("v1.9.6", "1.9.6")).toBe(0);
  });

  it("正式版大于同号预发布版", () => {
    expect(compareVersion("1.10.0", "1.10.0-beta")).toBeGreaterThan(0);
    expect(compareVersion("1.10.0-beta", "1.10.0")).toBeLessThan(0);
    expect(compareVersion("1.10.0-beta.2", "1.10.0-beta.1")).toBeGreaterThan(0);
  });

  it("非数字段按 0 处理，不抛异常", () => {
    expect(compareVersion("1.9.x", "1.9.0")).toBe(0);
  });
});

describe("versionUpdateState（检查更新的三种结论）", () => {
  it("没有已装版本 → 未安装", () => {
    expect(versionUpdateState("", "0.2.5")).toBe("missing");
    expect(versionUpdateState("   ", "0.2.5")).toBe("missing");
  });

  it("已装版本不低于最新版本 → 已是最新", () => {
    expect(versionUpdateState("0.2.5", "0.2.5")).toBe("latest");
    expect(versionUpdateState("v0.2.5", "0.2.5")).toBe("latest");
    // 本地比远端还新（用户手动放进去的 / 远端回滚）也不能提示升级
    expect(versionUpdateState("0.3.0", "0.2.5")).toBe("latest");
  });

  it("最新版本更高 → 有新版本", () => {
    expect(versionUpdateState("0.2.4", "0.2.5")).toBe("update");
    expect(versionUpdateState("0.9.9", "0.10.0")).toBe("update");
    expect(versionUpdateState("0.2.5-beta", "0.2.5")).toBe("update");
  });

  it("最新版本查不到时按已是最新处理，不误报升级", () => {
    expect(versionUpdateState("0.2.4", "")).toBe("latest");
  });
});

describe("fetchLatestVersion", () => {
  it("并发读取全部源并取最大版本，不被 jsDelivr 旧缓存拖住", async () => {
    // 关键回归：jsDelivr 有 12 小时 CDN 缓存，旧逻辑「第一个成功就返回」会永远读到 1.9.6
    mockSources({ jsdelivr: "1.9.6", giteeRaw: "1.10.0", giteeApi: "1.9.6", github: "1.10.0" });
    await expect(fetchLatestVersion()).resolves.toBe("1.10.0");
  });

  it("部分源失败时仍返回可用源中的最大版本", async () => {
    mockSources({ jsdelivr: null, giteeRaw: "1.10.0", giteeApi: null, github: null });
    await expect(fetchLatestVersion()).resolves.toBe("1.10.0");
  });

  it("存在 0.x 源版本时忽略旧 1.x（含缓存），在 0.x 中取最大", async () => {
    mockSources({ jsdelivr: "1.79.23", giteeRaw: "0.79.24", giteeApi: "1.79.23", github: "0.79.23" });
    await expect(fetchLatestVersion()).resolves.toBe("0.79.24");
  });

  it("只有 jsDelivr 可用时也能返回", async () => {
    mockSources({ jsdelivr: "1.10.0", giteeRaw: null, giteeApi: null, github: null });
    await expect(fetchLatestVersion()).resolves.toBe("1.10.0");
  });

  it("Gitee API 的 base64 content 能正确解码", async () => {
    mockSources({ jsdelivr: null, giteeRaw: null, giteeApi: "1.11.2", github: null });
    await expect(fetchLatestVersion()).resolves.toBe("1.11.2");
  });

  it("全部源失败时抛出包含失败原因的异常", async () => {
    mockSources({ jsdelivr: null, giteeRaw: null, giteeApi: null, github: null });
    await expect(fetchLatestVersion()).rejects.toThrow(/jsDelivr 返回 500/);
  });
});

describe("isZeroLineMigration（1.x → 0.x 桥接迁移）", () => {
  it("当前 1.x、远端 0.x 视为可迁移升级", () => {
    expect(isZeroLineMigration("1.79.23", "0.79.24")).toBe(true);
    expect(isZeroLineMigration("1.79.22", "0.79.24")).toBe(true);
  });

  it("0.x 或同代 1.x 不触发迁移特判", () => {
    expect(isZeroLineMigration("0.79.23", "0.79.24")).toBe(false);
    expect(isZeroLineMigration("0.79.24", "0.79.23")).toBe(false);
    expect(isZeroLineMigration("1.79.22", "1.79.23")).toBe(false);
    expect(isZeroLineMigration("0.79.23", "1.79.23")).toBe(false);
  });
});
