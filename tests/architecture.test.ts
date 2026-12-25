/**
 * 架构硬检查：把 AGENTS.md 里可机器判断、且最容易反复踩的红线变成静态扫描。
 *
 * 跑在 `npm test`（CI 同款），不新增 ESLint 等重依赖。
 * 每条规则都包含：规则名、文件:行号、原因、正确做法、AGENTS.md 参考段落。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "src");

interface Rule {
  id: string;
  title: string;
  why: string;
  fix: string;
  ref: string;
}

interface SourceFile {
  rel: string;
  content: string;
}

interface Violation {
  rule: Rule;
  file: string;
  line: number;
  text: string;
}

const RULE_NO_WITH_RESOLVERS: Rule = {
  id: "node20-no-with-resolvers",
  title: "禁止直接使用 Promise.withResolvers",
  why: "Promise.withResolvers 在 Node 20（CI）和老版 iOS 上不存在；本地 Node 22 能通过，但 CI 会全红（v1.40.9~v1.40.13 踩过）。",
  fix: "改用局部特征检测降级（参考 src/features/wiki/llm/acp/client.ts 的 newGate）或普通 Promise 构造函数。",
  ref: "AGENTS.md 第 3 节 / docs/conventions-notes.md「测试链固定为 vitest@^3.2.7 + vite@^6」",
};

const RULE_NODE_GUARD: Rule = {
  id: "node-api-guard",
  title: "桌面端 Node API 必须经 getNodeRequire() 守卫",
  why: "Obsidian 只在桌面端注入全局 require；裸 require 或静态 import node:* 会在非桌面环境直接崩，违背「桌面端专有 API 一律经守卫」的红线。",
  fix: "从 src/core/node.ts 导入 getNodeRequire()，拿到非空 require 后再调用；拿不到时返回/抛出「仅桌面端支持」。",
  ref: "AGENTS.md 第 3 节 / docs/conventions-notes.md「桌面端专有 API 一律走 getNodeRequire() 守卫」",
};

const RULE_LLM_BOUNDARY: Rule = {
  id: "llm-protocol-boundary",
  title: "LLM 协议层不得依赖 obsidian 或 DOM",
  why: "src/features/wiki/llm/ 是协议与纯逻辑层，必须在 Node 下可直接单测；耦合宿主或 DOM 会让协议测试失效、也破坏分层。",
  fix: "把 Obsidian / DOM 相关代码放到 src/features/wiki/ui/；协议层只保留类型、SSE、HTTP、会话与纯逻辑。",
  ref: "AGENTS.md 第 3 节 / docs/llm-chat-notes.md「LLM 协议层不依赖 obsidian / DOM」",
};

const RULE_TOOLTIP: Rule = {
  id: "tooltip-unified",
  title: "悬浮提示统一走 data-tip / attachTooltip，禁止 setTooltip 与 &#10;",
  why: "Obsidian 的 setTooltip 悬停约 1 秒才出；data-tip 里的 &#10; 会被当字面文本显示（v1.41.5 踩过）。",
  fix: "静态模板写 data-tip（多行用真实换行 / 模板字符串里的 \\n），JS 创建控件用 attachTooltip()；不要调用 setTooltip()。",
  ref: "AGENTS.md 第 3 节 / docs/conventions-notes.md「所有悬浮提示统一走基层组件 tooltip.ts」「HTML 属性里的多行提示用真实换行」",
};

const RULE_WORKSPACE_SCOPE: Rule = {
  id: "workspace-event-scope",
  title: "功能里不得直接 workspace.on，必须挂到 host.scope",
  why: "直接 workspace.on 忘了 offref 会在热重载后残留监听，右键菜单 / 回调叠出多条；功能停用也撤不掉。",
  fix: "用 host.scope.onWorkspace(event, callback)，由 scope 在功能停用 / 插件卸载时统一回收（见 src/core/host/scope.ts）。",
  ref: "AGENTS.md 第 3 节 / docs/conventions-notes.md「功能里的 workspace.on / document.addEventListener / 定时器一律挂 host.scope」",
};

const RULE_OBSIDIAN_UI = {
  id: "own-ui-components",
  title: "弹窗 / 轻提示 / 选择器 / 设置行 / 表单组件必须用自研组件",
  why: "Obsidian 的 Modal / Notice / Setting 等宿主 UI 的 DOM 与样式属于内部实现，升级或换主题就会变形；插件已统一提供等价自研组件。",
  fix: "从 src/core/ui/ 导入：modal（Modal / isTopmostModal）、notice（Notice）、suggest-modal（SuggestModal / FuzzySuggestModal）、setting（Setting）、form（ButtonComponent / TextAreaComponent）、menu（自建右键菜单）。",
  ref: "AGENTS.md 第 3 节「自研 UI 组件」/ docs/conventions-notes.md「UI 组件自研约定」",
} satisfies Rule;

const RULE_ATTACHMENT_FOLDER: Rule = {
  id: "attachment-folder-single",
  title: "附件目录读取只允许一处实现（core/attachment-folder.ts）",
  why: "压缩包导入与 GP 复盘上传截图都依赖 Obsidian 的 attachmentFolderPath 与 .obsidian/app.json 兜底；两处各写一份会慢慢分叉（曾同时存在两份几乎相同的读取逻辑）。",
  fix: "从 src/core/attachment-folder.ts 导入 resolveAttachmentFolder / readAttachmentFolder，不要直接 getConfig(\"attachmentFolderPath\")。",
  ref: "AGENTS.md 第 3 节 / docs/conventions-notes.md「共用实现只留一份」",
};

const RULE_IMPORT_CYCLES: Rule = {
  id: "no-module-import-cycle",
  title: "src 模块之间不得存在导入循环（含 import type）",
  why: "类型回边也会把入口 / 设置 / 功能 / UI 绑成环：v1.74.3 体检时存在 main ↔ settings ↔ features 43 模块大环、llm-chat-view ↔ commands 8 模块环、style-settings runtime ↔ ui 3 模块环，依赖方向被掩盖，改一处容易牵一片。",
  fix: "把共享契约抽到独立类型文件（如 core/settings/plugin-host.ts、style-settings/runtime-types.ts、wiki/commands/host.ts），双方 import type；禁止核心层反向 import 入口 main.ts。",
  ref: "AGENTS.md 第 3 节 / docs/conventions-notes.md「模块导入不得成环」 / docs/code-map.md",
};

function toPosix(path: string): string {
  return path.split("\\").join("/");
}

function collectFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...collectFiles(full));
    else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name)) result.push(full);
  }
  return result;
}

const SOURCE_FILES: SourceFile[] = collectFiles(SRC).map((full) => ({
  rel: toPosix(relative(ROOT, full)),
  content: readFileSync(full, "utf8"),
}));

function scan(rule: Rule, file: string, content: string, patterns: RegExp[]): Violation[] {
  const violations: Violation[] = [];
  content.split(/\r?\n/).forEach((line, index) => {
    if (patterns.some((pattern) => pattern.test(line))) {
      violations.push({ rule, file, line: index + 1, text: line.trim() });
    }
  });
  return violations;
}

function formatViolations(violations: Violation[]): string {
  if (violations.length === 0) return "";
  return [
    `发现 ${violations.length} 处违反架构红线：`,
    ...violations.map((violation) =>
      [
        `- [${violation.rule.id}] ${violation.rule.title}`,
        `  位置：${violation.file}:${violation.line}`,
        `  代码：${violation.text}`,
        `  原因：${violation.rule.why}`,
        `  正确做法：${violation.rule.fix}`,
        `  参考：${violation.rule.ref}`,
      ].join("\n"),
    ),
  ].join("\n");
}

function assertNoViolations(violations: Violation[]): void {
  if (violations.length > 0) throw new Error(formatViolations(violations));
}

// ---------- 规则实现（同时供真实扫描与反例自检使用） ----------

const WITH_RESOLVERS_ALLOWED = new Set(["src/features/wiki/llm/acp/client.ts"]);

function checkWithResolvers(files: SourceFile[]): Violation[] {
  return files
    .filter((file) => !WITH_RESOLVERS_ALLOWED.has(file.rel))
    .flatMap((file) =>
      scan(RULE_NO_WITH_RESOLVERS, file.rel, file.content, [
        /Promise\s*\.\s*withResolvers\s*(?:<[^>\n]*>)?\s*\(/,
      ]),
    );
}

const NODE_MODULE_IMPORT =
  /(?:from\s*|import\s*\(\s*)["'](?:node:)?(?:fs|fs\/promises|path|os|child_process|http|https|crypto|url|module|process|electron|@electron\/remote)["']/;
const BARE_REQUIRE = /\brequire\s*\(/;

function checkNodeGuard(files: SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    violations.push(...scan(RULE_NODE_GUARD, file.rel, file.content, [NODE_MODULE_IMPORT]));
    if (/\bgetNodeRequire\b/.test(file.content)) continue;
    violations.push(...scan(RULE_NODE_GUARD, file.rel, file.content, [BARE_REQUIRE]));
  }
  return violations;
}

const ATTACHMENT_FOLDER_ALLOWED = new Set(["src/core/attachment-folder.ts"]);

function checkAttachmentFolderReads(files: SourceFile[]): Violation[] {
  return files
    .filter((file) => !ATTACHMENT_FOLDER_ALLOWED.has(file.rel))
    .flatMap((file) =>
      scan(RULE_ATTACHMENT_FOLDER, file.rel, file.content, [
        /\bgetConfig\s*\(\s*["']attachmentFolderPath["']/,
      ]),
    );
}

const LLM_PROTOCOL_PREFIX = "src/features/wiki/llm/";
const LLM_FORBIDDEN = [
  /from\s+["']obsidian["']/,
  /\bdocument\s*\./,
  /\bwindow\s*\./,
  /\b(?:HTMLElement|HTMLInputElement|HTMLTextAreaElement|HTMLDivElement|HTMLButtonElement|HTMLCanvasElement|MutationObserver|ResizeObserver)\b/,
  /\b(?:navigator|localStorage)\s*\./,
];

function checkLlmBoundary(files: SourceFile[]): Violation[] {
  return files
    .filter((file) => file.rel.startsWith(LLM_PROTOCOL_PREFIX))
    .flatMap((file) => scan(RULE_LLM_BOUNDARY, file.rel, file.content, LLM_FORBIDDEN));
}

function checkTooltipUsage(files: SourceFile[]): Violation[] {
  return files.flatMap((file) =>
    scan(RULE_TOOLTIP, file.rel, file.content, [
      /\bsetTooltip\s*\(/,
      /data-tip\s*=\s*["'][^"']*&#10;/,
    ]),
  );
}

const WORKSPACE_SCOPE_ALLOWED = new Set(["src/core/host/scope.ts"]);

function checkWorkspaceScope(files: SourceFile[]): Violation[] {
  return files
    .filter((file) => !WORKSPACE_SCOPE_ALLOWED.has(file.rel))
    .flatMap((file) =>
      scan(RULE_WORKSPACE_SCOPE, file.rel, file.content, [/\bworkspace\s*\.\s*on\s*\(/]),
    );
}

const FORBIDDEN_OBSIDIAN_UI = new Set([
  "Modal",
  "Notice",
  "SuggestModal",
  "FuzzySuggestModal",
  "Setting",
  "ButtonComponent",
  "TextAreaComponent",
]);
const OBSIDIAN_IMPORT_BLOCK = /import\s*\{([\s\S]*?)\}\s*from\s*["']obsidian["']/g;

function checkObsidianUiImports(files: SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    for (const match of file.content.matchAll(OBSIDIAN_IMPORT_BLOCK)) {
      const names = match[1]
        .split(",")
        .map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim())
        .filter(Boolean);
      const hit = names.find((name) => FORBIDDEN_OBSIDIAN_UI.has(name));
      if (!hit) continue;
      const line = file.content.slice(0, match.index ?? 0).split(/\r?\n/).length;
      violations.push({
        rule: RULE_OBSIDIAN_UI,
        file: file.rel,
        line,
        text: `import { ${names.join(", ")} } from "obsidian"`,
      });
    }
  }
  return violations;
}

const IMPORT_STATEMENT =
  /^[ \t]*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s*)?["']([^"']+)["']/gm;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

function resolveRelativeImport(
  fromRel: string,
  spec: string,
  known: Set<string>,
): string | null {
  if (!spec.startsWith(".")) return null;
  const base = posix.normalize(
    posix.join(posix.dirname(fromRel), spec.replace(/\.js$/, "")),
  );
  for (const candidate of [`${base}.ts`, `${base}/index.ts`, base]) {
    if (known.has(candidate)) return candidate;
  }
  return null;
}

function findImportCycles(files: SourceFile[]): Violation[] {
  const known = new Set(files.map((file) => file.rel));
  const graph = new Map<string, string[]>();
  for (const file of files) {
    const specs = [
      ...[...file.content.matchAll(IMPORT_STATEMENT)].map((match) => match[1]),
      ...[...file.content.matchAll(DYNAMIC_IMPORT)].map((match) => match[1]),
    ];
    const deps = new Set<string>();
    for (const spec of specs) {
      const target = resolveRelativeImport(file.rel, spec, known);
      if (target && target !== file.rel) deps.add(target);
    }
    graph.set(file.rel, [...deps]);
  }

  let nextIndex = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const cycles: string[][] = [];

  const visit = (node: string): void => {
    index.set(node, nextIndex);
    low.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);
    for (const dep of graph.get(node) ?? []) {
      if (!index.has(dep)) {
        visit(dep);
        low.set(node, Math.min(low.get(node)!, low.get(dep)!));
      } else if (onStack.has(dep)) {
        low.set(node, Math.min(low.get(node)!, index.get(dep)!));
      }
    }
    if (low.get(node) !== index.get(node)) return;
    const component: string[] = [];
    let popped: string;
    do {
      popped = stack.pop()!;
      onStack.delete(popped);
      component.push(popped);
    } while (popped !== node);
    if (component.length > 1) cycles.push(component.sort());
  };

  for (const node of graph.keys()) {
    if (!index.has(node)) visit(node);
  }
  return cycles.map((component) => ({
    rule: RULE_IMPORT_CYCLES,
    file: component[0],
    line: 1,
    text: component.join(" ↔ "),
  }));
}

// ---------- 真实源码扫描 ----------

describe("架构硬检查（AGENTS.md 红线）", () => {
  it("Node 20 兼容：禁止直接使用 Promise.withResolvers", () => {
    assertNoViolations(checkWithResolvers(SOURCE_FILES));
  });

  it("桌面端 Node API 必须经 getNodeRequire() 守卫", () => {
    assertNoViolations(checkNodeGuard(SOURCE_FILES));
  });

  it("LLM 协议层不得依赖 obsidian 或 DOM", () => {
    assertNoViolations(checkLlmBoundary(SOURCE_FILES));
  });

  it("悬浮提示统一走 data-tip / attachTooltip，禁止 setTooltip 与 &#10;", () => {
    assertNoViolations(checkTooltipUsage(SOURCE_FILES));
  });

  it("功能里不得直接 workspace.on，必须挂到 host.scope", () => {
    assertNoViolations(checkWorkspaceScope(SOURCE_FILES));
  });

  it("弹窗 / 轻提示 / 选择器 / 设置行 / 表单组件必须用自研组件", () => {
    assertNoViolations(checkObsidianUiImports(SOURCE_FILES));
  });

  it("附件目录读取统一走 core/attachment-folder.ts", () => {
    assertNoViolations(checkAttachmentFolderReads(SOURCE_FILES));
  });

  it("模块之间不得存在导入循环（含 import type）", () => {
    assertNoViolations(findImportCycles(SOURCE_FILES));
  });
});

// ---------- 反例自检：确认规则真的会拦住，且报错可直接指导修改 ----------

describe("规则自检（反例必须被拦住且文案可指导修改）", () => {
  function expectBlocked(violations: Violation[], rule: Rule, location: string): void {
    expect(violations).toHaveLength(1);
    const message = formatViolations(violations);
    expect(message).toContain(`[${rule.id}]`);
    expect(message).toContain(location);
    expect(message).toContain("原因：");
    expect(message).toContain("正确做法：");
    expect(message).toContain("AGENTS.md");
  }

  it("Promise.withResolvers 反例", () => {
    const violations = checkWithResolvers([
      { rel: "src/features/demo.ts", content: "const gate = Promise.withResolvers<void>();\n" },
    ]);
    expectBlocked(violations, RULE_NO_WITH_RESOLVERS, "src/features/demo.ts:1");
  });

  it("Node API 守卫反例（裸 require）", () => {
    const violations = checkNodeGuard([
      { rel: "src/features/demo.ts", content: 'const fs = require("fs");\n' },
    ]);
    expectBlocked(violations, RULE_NODE_GUARD, "src/features/demo.ts:1");
  });

  it("Node API 守卫反例（静态 import node:）", () => {
    const violations = checkNodeGuard([
      {
        rel: "src/features/demo.ts",
        content: 'import { readFileSync } from "node:fs";\nimport { getNodeRequire } from "../core/node";\n',
      },
    ]);
    expectBlocked(violations, RULE_NODE_GUARD, "src/features/demo.ts:1");
  });

  it("LLM 协议层反例（import obsidian / 访问 DOM）", () => {
    const violations = checkLlmBoundary([
      {
        rel: "src/features/wiki/llm/demo.ts",
        content: 'import { Notice } from "obsidian";\nconst el = document.createElement("div");\n',
      },
    ]);
    expect(violations).toHaveLength(2);
    const message = formatViolations(violations);
    expect(message).toContain("[llm-protocol-boundary]");
    expect(message).toContain("src/features/wiki/llm/demo.ts:1");
    expect(message).toContain("src/features/wiki/llm/demo.ts:2");
  });

  it("悬浮提示反例（setTooltip 与 data-tip 里的 &#10;）", () => {
    const violations = checkTooltipUsage([
      {
        rel: "src/features/demo.ts",
        content: 'setTooltip(el, "x");\nconst html = `<span data-tip="a&#10;b">?</span>`;\n',
      },
    ]);
    expect(violations).toHaveLength(2);
    const message = formatViolations(violations);
    expect(message).toContain("[tooltip-unified]");
    expect(message).toContain("src/features/demo.ts:1");
    expect(message).toContain("src/features/demo.ts:2");
  });

  it("workspace.on 反例", () => {
    const violations = checkWorkspaceScope([
      { rel: "src/features/demo.ts", content: 'workspace.on("file-open", handler);\n' },
    ]);
    expectBlocked(violations, RULE_WORKSPACE_SCOPE, "src/features/demo.ts:1");
  });

  it("Obsidian UI 组件反例", () => {
    const violations = checkObsidianUiImports([
      {
        rel: "src/features/demo.ts",
        content: 'import { App, Modal, Notice } from "obsidian";\nnew Notice("x");\n',
      },
    ]);
    expectBlocked(violations, RULE_OBSIDIAN_UI, "src/features/demo.ts:1");
  });

  it("附件目录读取反例", () => {
    const violations = checkAttachmentFolderReads([
      {
        rel: "src/features/demo.ts",
        content: 'const raw = vault.getConfig("attachmentFolderPath");\n',
      },
    ]);
    expectBlocked(violations, RULE_ATTACHMENT_FOLDER, "src/features/demo.ts:1");
  });

  it("导入循环反例（含 import type 与目录 index 解析）", () => {
    const violations = findImportCycles([
      { rel: "src/features/a.ts", content: 'import type { B } from "./b";\n' },
      { rel: "src/features/b/index.ts", content: 'import { a } from "../a";\n' },
    ]);
    expectBlocked(violations, RULE_IMPORT_CYCLES, "src/features/a.ts:1");
    expect(violations[0].text).toContain("src/features/b/index.ts");
    expect(
      findImportCycles([
        { rel: "src/features/a.ts", content: 'import { b } from "./b";\n' },
        { rel: "src/features/b.ts", content: "export const b = 1;\n" },
      ]),
    ).toEqual([]);
  });
});
