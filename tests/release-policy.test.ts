import { describe, expect, it } from "vitest";
import { bumpVersion, decideBump, nextBridgeVersion } from "../scripts/version-policy.mjs";

describe("版本号策略", () => {
  it("feat 不再自动升 minor，自动只升 patch 并提示显式 --bump minor", () => {
    const decision = decideBump([{ subject: "fix: 修个 bug" }, { subject: "feat(wiki): 新面板" }]);
    expect(decision.kind).toBe("patch");
    expect(decision.reason).toContain("feat(wiki)");
    expect(decision.reason).toContain("--bump minor");
  });

  it("fix / chore / docs 只升 patch", () => {
    const decision = decideBump([
      { subject: "fix(any-to-md): 修复超时" },
      { subject: "chore: 升级依赖" },
      { subject: "docs: 更新说明" },
    ]);
    expect(decision.kind).toBe("patch");
  });

  it("`!:` 与 BREAKING CHANGE 判为不兼容变更（major），0.x 下按 minor 进位", () => {
    expect(decideBump([{ subject: "feat!: 重命名命令 id" }]).kind).toBe("major");
    expect(
      decideBump([{ subject: "feat: 新功能", body: "BREAKING CHANGE: 配置结构不兼容" }]).kind,
    ).toBe("major");
    expect(bumpVersion("0.79.22", "major")).toBe("0.80.0");
  });

  it("没有提交时按 patch", () => {
    expect(decideBump([]).kind).toBe("patch");
  });

  it("版本号第一位锁定为 0，只递增后两位（SemVer 0.x 阶段）", () => {
    expect(bumpVersion("0.79.22", "patch")).toBe("0.79.23");
    expect(bumpVersion("0.79.22", "minor")).toBe("0.80.0");
    // 不兼容变更（major）按 minor 进位，绝不产出 1.0.0 / 2.0.0
    expect(bumpVersion("0.79.22", "major")).toBe("0.80.0");
    expect(bumpVersion("0.0.9", "patch")).toBe("0.0.10");
    expect(bumpVersion("0.9.9", "minor")).toBe("0.10.0");
    // 历史 1.x 首次过渡到 0.x
    expect(bumpVersion("1.79.22", "patch")).toBe("0.79.23");
    expect(bumpVersion("1.79.22", "minor")).toBe("0.80.0");
    expect(bumpVersion("1.79.22", "major")).toBe("0.80.0");
    expect(() => bumpVersion("v1.2.3", "patch")).toThrow(/不合法/);
  });

  it("桥接版本从最新 1.x.y 升一位 patch，其它输入报错", () => {
    expect(nextBridgeVersion("1.79.22")).toBe("1.79.23");
    expect(nextBridgeVersion("1.0.9")).toBe("1.0.10");
    expect(() => nextBridgeVersion("0.79.23")).toThrow(/1\.x\.y/);
  });
});
