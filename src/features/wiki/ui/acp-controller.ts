/**
 * ACP 控制器：把协议客户端接到 Obsidian。
 *
 * 职责：
 * - 按设置启动代理、建立会话；
 * - 文件读写走 Vault adapter（Vault 外走 Node fs），写前按策略弹窗确认并记录 diff；
 * - 权限请求、终端命令走统一确认弹窗，支持「本会话始终允许」；
 * - 审计写入 `<configDir>/plugins/obplugin/llm-audit.jsonl`；
 * - plan 更新同步到 `<wikiRoot>/todo.md`。
 */
import { App } from "obsidian";
import type { FeatureHost } from "../../../core/feature";
import { AcpClient } from "../llm/acp/client";
import type {
  AcpClientHost,
  AcpPermissionOutcome,
  AcpPermissionRequest,
  AcpPlanEntry,
  AcpSessionUpdate,
} from "../llm/acp/types";
import { JSON_RPC_ERRORS } from "../llm/acp/types";
import { JsonRpcError, getNodeRequire } from "../llm/acp/transport";
import { AuditLog } from "../llm/audit";
import { diffLines, diffStat, formatDiff } from "../llm/diff";
import { hasParentSegment, isUnder, normalizeVaultPath } from "../logic/paths";
import { syncTodo } from "../logic/todo";
import { buildAgentLaunch } from "../runtime/runtime";
import { createTerminalHost } from "./acp-terminal";
import { ApprovalModal, type ApprovalChoice, type ApprovalOptions } from "./modals";
import { resolveBasePath } from "./vault-git";
import { WikiService } from "./wiki-service";

const AUDIT_FILE = "llm-audit.jsonl";
const DIFF_PREVIEW_LIMIT = 8000;

export interface AcpControllerOptions {
  app: App;
  plugin: FeatureHost;
  /** 指定运行时；为空时使用全局设置 */
  runtimeId?: string;
}

export class AcpController {
  private client: AcpClient | null = null;
  private sessionId: string | null = null;
  private readonly alwaysAllowed = new Set<string>();
  /** ingest 代理直写期间自动放行的写入前缀（Vault 相对路径），用完即清 */
  private readonly autoWritePrefixes: string[] = [];
  private readonly audit: AuditLog;
  private readonly basePath: string;
  private readonly wiki: WikiService;
  /** 代理进程最近输出的 stderr，启动/请求失败时附在错误里便于定位 */
  private readonly stderrTail: string[] = [];

  constructor(private readonly options: AcpControllerOptions) {
    this.basePath = resolveBasePath(options.app);
    this.audit = new AuditLog((line) => this.appendAudit(line));
    this.wiki = new WikiService(options.app, () => options.plugin.settings.llm.wikiRoot);
  }

  async ensure(): Promise<{ client: AcpClient; sessionId: string }> {
    if (this.client && this.sessionId) {
      return { client: this.client, sessionId: this.sessionId };
    }

    const llm = this.options.plugin.settings.llm;
    const runtimeId = this.options.runtimeId || llm.runtimeId;
    const launch = buildAgentLaunch(llm, runtimeId);
    // DeepSeek Harness 允许直接复用官方客户端的凭证；其它运行时必须显式配置密钥
    if (
      runtimeId !== "deepseek-harness" &&
      !launch.env.ANTHROPIC_API_KEY &&
      !launch.env.OPENAI_API_KEY &&
      !launch.env.DEEPSEEK_API_KEY
    ) {
      throw new Error("请先在设置面板粘贴 API Key，ACP 会自动复用它");
    }
    if (!this.basePath) {
      throw new Error("无法获取 Vault 路径，ACP 仅桌面端可用");
    }

    const host: AcpClientHost = {
      readFile: (request) => this.readText(request.path, request.line, request.limit),
      writeFile: (request) => this.handleWrite(request.path, request.content),
      requestPermission: (request) => this.handlePermission(request),
      terminal: this.createTerminal(),
    };

    const client = await AcpClient.start({
      launch,
      cwd: this.basePath,
      host,
      onStderr: (text) => {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) this.stderrTail.push(line.trim());
        }
        if (this.stderrTail.length > 20) this.stderrTail.splice(0, this.stderrTail.length - 20);
        console.warn("[obplugin] ACP:", text.trim());
      },
    });
    const sessionId = await client.newSession(this.basePath);

    this.client = client;
    this.sessionId = sessionId;
    await this.audit.record({ type: "session", sessionId, detail: "ACP 会话已建立" });
    return { client, sessionId };
  }

  async *prompt(text: string): AsyncGenerator<AcpSessionUpdate, void, void> {
    try {
      const { client, sessionId } = await this.ensure();
      await this.audit.record({
        type: "prompt",
        sessionId,
        detail: clip(text, 200),
      });
      yield* client.prompt(sessionId, text);
    } catch (error) {
      throw this.withStderr(error);
    }
  }

  /** 给错误补上代理 stderr 尾部：启动失败 / 配额不足时通常只在这里有线索 */
  private withStderr(error: unknown): Error {
    const base = error instanceof Error ? error : new Error(String(error));
    if (this.stderrTail.length === 0) return base;
    const tail = this.stderrTail.slice(-6).join("\n");
    return new Error(`${base.message}\n\n代理输出（最近几行）：\n${tail}`);
  }

  /** 停止当前会话：先通知代理取消，再关闭连接 */
  stop(): void {
    if (this.client && this.sessionId) this.client.cancel(this.sessionId);
    this.client?.close();
    this.client = null;
    this.sessionId = null;
  }

  close(): void {
    this.client?.close();
    this.client = null;
    this.sessionId = null;
  }

  /** 把 ACP plan 同步到 wikiRoot/todo.md，保留用户手写段落 */
  async syncPlan(entries: AcpPlanEntry[]): Promise<void> {
    const existing = await this.wiki.readTodo();
    await this.wiki.writeTodo(syncTodo(existing, entries, Date.now()));
  }

  /**
   * 临时自动放行某个目录下的写入（仅用于 ingest 代理直写）。
   * 仍然记录审计，且不涉及删除；调用方结束后必须 clearWritePrefixes()。
   */
  allowWritePrefix(prefix: string): void {
    const normalized = normalizeVaultPath(prefix);
    if (normalized && !this.autoWritePrefixes.includes(normalized)) {
      this.autoWritePrefixes.push(normalized);
    }
  }

  clearWritePrefixes(): void {
    this.autoWritePrefixes.length = 0;
  }

  /** 该 Vault 路径是否命中 ingest 临时放行前缀 */
  private isAutoWriteAllowed(vaultPath: string | null): boolean {
    if (!vaultPath || hasParentSegment(vaultPath)) return false;
    return this.autoWritePrefixes.some((prefix) => isUnder(prefix, vaultPath));
  }

  // ---------- 代理请求 ----------

  private async readText(path: string, line?: number, limit?: number): Promise<string> {
    const full = await this.readWhole(path);
    if (line === undefined && limit === undefined) return full;
    const lines = full.split(/\r?\n/);
    const start = Math.max(0, (line ?? 1) - 1);
    const end = limit && limit > 0 ? start + limit : undefined;
    return lines.slice(start, end).join("\n");
  }

  private async readWhole(path: string): Promise<string> {
    const vaultPath = this.toVaultPath(path);
    if (vaultPath !== null) {
      return this.options.app.vault.adapter.read(vaultPath);
    }
    const fs = this.nodeFs();
    if (!fs) throw new Error(`读取文件仅桌面端支持：${path}`);
    return fs.readFileSync(path, "utf8") as string;
  }

  private async handleWrite(path: string, content: string): Promise<void> {
    const vaultPath = this.toVaultPath(path);
    const key = `write:${vaultPath ?? path}`;
    const policy = this.options.plugin.settings.llm.writePolicy;
    const autoAllowed = this.isAutoWriteAllowed(vaultPath);

    let previous = "";
    try {
      previous = await this.readWhole(path);
    } catch {
      previous = "";
    }
    const hunks = diffLines(previous, content);
    const stat = diffStat(hunks);

    if (policy !== "allow" && !autoAllowed && !this.alwaysAllowed.has(key)) {
      const choice = await this.ask({
        heading: "AI 请求写入文件",
        message: `${vaultPath ?? path}（新增 ${stat.added} 行 / 删除 ${stat.removed} 行）`,
        detail: clip(formatDiff(hunks), DIFF_PREVIEW_LIMIT) || "（文件内容无变化）",
      });
      if (choice === "reject") {
        await this.audit.record({
          type: "write",
          detail: `拒绝写入 ${vaultPath ?? path}`,
          data: { path },
        });
        throw new JsonRpcError({
          code: JSON_RPC_ERRORS.permissionDenied,
          message: "用户拒绝了文件写入",
        });
      }
      if (choice === "always") this.alwaysAllowed.add(key);
    }

    if (vaultPath !== null) {
      await this.ensureParent(vaultPath);
      await this.options.app.vault.adapter.write(vaultPath, content);
    } else {
      const fs = this.nodeFs();
      if (!fs) throw new Error(`写入文件仅桌面端支持：${path}`);
      const pathModule = getNodeRequire()?.("path") as
        | { dirname: (value: string) => string }
        | undefined;
      fs.mkdirSync(pathModule?.dirname(path) ?? ".", { recursive: true });
      fs.writeFileSync(path, content, "utf8");
    }

    await this.audit.record({
      type: "write",
      detail: `写入 ${vaultPath ?? path}${autoAllowed ? "（ingest 自动允许）" : ""}`,
      data: { path, added: stat.added, removed: stat.removed },
    });
  }

  private async handlePermission(request: AcpPermissionRequest): Promise<AcpPermissionOutcome> {
    const options = Array.isArray(request.options) ? request.options : [];
    const allowOnce = options.find((item) => item.kind === "allow_once");
    const allowAlways = options.find((item) => item.kind === "allow_always");
    const allow = allowOnce ?? allowAlways;
    const title = request.toolCall?.title ?? "AI 请求额外权限";
    const key = `perm:${request.toolCall?.toolCallId ?? title}`;

    if (!allow) return { outcome: "cancelled" };
    if (this.alwaysAllowed.has(key)) {
      return { outcome: "selected", optionId: allow.optionId };
    }

    const choice = await this.ask({
      heading: "AI 请求权限",
      message: title,
      detail: clip(stringify(request.toolCall?.rawInput), DIFF_PREVIEW_LIMIT),
    });
    await this.audit.record({
      type: "permission",
      sessionId: request.sessionId,
      detail: `${choice === "reject" ? "拒绝" : "允许"}：${title}`,
    });

    if (choice === "reject") return { outcome: "cancelled" };
    if (choice === "always") this.alwaysAllowed.add(key);
    return {
      outcome: "selected",
      optionId: (choice === "always" ? allowAlways ?? allow : allow).optionId,
    };
  }

  private createTerminal(): AcpClientHost["terminal"] {
    try {
      return createTerminalHost(async (request) => {
        const key = `terminal:${request.command}`;
        const policy = this.options.plugin.settings.llm.terminalPolicy;
        if (policy === "allow" || this.alwaysAllowed.has(key)) {
          await this.audit.record({
            type: "terminal",
            detail: `执行 ${request.command} ${request.args.join(" ")}`.trim(),
          });
          return true;
        }
        const choice = await this.ask({
          heading: "AI 请求执行命令",
          message: "允许在终端执行以下命令？",
          detail: clip([request.command, ...request.args].join(" "), DIFF_PREVIEW_LIMIT),
        });
        await this.audit.record({
          type: "terminal",
          detail: `${choice === "reject" ? "拒绝" : "允许"}：${request.command}`,
        });
        if (choice === "always") this.alwaysAllowed.add(key);
        return choice !== "reject";
      });
    } catch (error) {
      console.warn("[obplugin] 终端能力不可用", error);
      return undefined;
    }
  }

  // ---------- 工具 ----------

  private ask(options: ApprovalOptions): Promise<ApprovalChoice> {
    return new Promise((resolve) => {
      new ApprovalModal(this.options.app, options, resolve).open();
    });
  }

  /** 绝对路径落在 Vault 内时转成相对路径；相对路径按 Vault 处理；否则返回 null */
  private toVaultPath(path: string): string | null {
    const normalized = path.replace(/\\/g, "/");
    const base = this.basePath.replace(/\\/g, "/").replace(/\/+$/, "");
    if (base && (normalized === base || normalized.startsWith(`${base}/`))) {
      return normalized.slice(base.length + 1);
    }
    if (!/^[A-Za-z]:/.test(normalized) && !normalized.startsWith("/")) {
      return normalized;
    }
    return null;
  }

  private async ensureParent(path: string): Promise<void> {
    const adapter = this.options.app.vault.adapter;
    const segments = path.split("/");
    segments.pop();
    let current = "";
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment;
      if (!(await adapter.exists(current))) await adapter.mkdir(current);
    }
  }

  private nodeFs(): {
    readFileSync: (path: string, encoding: string) => string;
    writeFileSync: (path: string, data: string, encoding: string) => void;
    mkdirSync: (path: string, options: { recursive: boolean }) => void;
  } | null {
    const nodeRequire = getNodeRequire();
    if (!nodeRequire) return null;
    try {
      return nodeRequire("fs");
    } catch {
      return null;
    }
  }

  private async appendAudit(line: string): Promise<void> {
    const adapter = this.options.app.vault.adapter;
    const path = `${this.options.app.vault.configDir}/plugins/${this.options.plugin.manifest.id}/${AUDIT_FILE}`;
    let existing = "";
    try {
      if (await adapter.exists(path)) existing = await adapter.read(path);
    } catch {
      existing = "";
    }
    await adapter.write(path, `${existing}${line}\n`);
  }
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断）` : text;
}

function stringify(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
