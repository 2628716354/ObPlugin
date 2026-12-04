/**
 * ACP 终端宿主（桌面端）：用 Node 的 child_process 执行命令，并把输出回传给代理。
 *
 * 是否允许执行由注入的 `authorize` 决定（策略为 allow 或用户确认）。
 * 拿不到 Node 环境时由调用方不注入终端能力。
 */
import type { AcpTerminalHost } from "../llm/acp/types";
import { getNodeRequire } from "../../../core/node";

export interface TerminalRequest {
  command: string;
  args: string[];
  cwd?: string;
}

export type TerminalAuthorizer = (request: TerminalRequest) => Promise<boolean>;

interface TerminalState {
  child: any;
  output: string;
  truncated: boolean;
  exitCode?: number;
  signal?: string;
  closed: Promise<{ exitCode?: number; signal?: string }>;
}

const OUTPUT_LIMIT = 100_000;

export function createTerminalHost(
  authorize: TerminalAuthorizer,
  limit = OUTPUT_LIMIT,
): AcpTerminalHost {
  const nodeRequire = getNodeRequire();
  if (!nodeRequire) {
    throw new Error("终端能力仅桌面端支持");
  }
  const childProcess = nodeRequire("child_process") as {
    spawn: (command: string, args: string[], options: Record<string, unknown>) => any;
  };

  const terminals = new Map<string, TerminalState>();
  let sequence = 0;

  return {
    async create(request): Promise<string> {
      if (!(await authorize(request))) {
        throw new Error("终端命令被用户拒绝");
      }
      const id = `term-${++sequence}`;
      const child = childProcess.spawn(request.command, request.args, {
        cwd: request.cwd,
        env: { ...process.env, ...(request.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      });

      const state: TerminalState = {
        child,
        output: "",
        truncated: false,
        closed: Promise.resolve({}),
      };

      const append = (chunk: Buffer): void => {
        state.output += chunk.toString("utf8");
        if (state.output.length > limit) {
          state.output = state.output.slice(-limit);
          state.truncated = true;
        }
      };
      child.stdout?.on("data", append);
      child.stderr?.on("data", append);

      state.closed = new Promise((resolve) => {
        child.on("close", (code: number | null, signal: string | null) => {
          state.exitCode = code ?? undefined;
          state.signal = signal ?? undefined;
          resolve({ exitCode: state.exitCode, signal: state.signal });
        });
        // 命令不存在 / 无执行权限走 error 事件；不监听会抛未捕获异常且 waitForExit 永不结束
        child.on("error", (error: Error) => {
          append(Buffer.from(`\n命令启动失败：${error.message}\n`));
          state.exitCode = -1;
          resolve({ exitCode: -1, signal: undefined });
        });
      });

      terminals.set(id, state);
      return id;
    },

    async output(terminalId) {
      const state = terminals.get(terminalId);
      if (!state) throw new Error(`终端不存在：${terminalId}`);
      return {
        output: state.output,
        truncated: state.truncated,
        exitStatus:
          state.exitCode !== undefined || state.signal !== undefined
            ? { exitCode: state.exitCode, signal: state.signal }
            : undefined,
      };
    },

    async waitForExit(terminalId) {
      const state = terminals.get(terminalId);
      if (!state) throw new Error(`终端不存在：${terminalId}`);
      return state.closed;
    },

    async kill(terminalId) {
      const state = terminals.get(terminalId);
      if (!state) return;
      try {
        state.child.kill();
      } catch {
        /* 进程可能已退出 */
      }
    },

    async release(terminalId) {
      const state = terminals.get(terminalId);
      if (!state) return;
      try {
        state.child.kill();
      } catch {
        /* 忽略 */
      }
      terminals.delete(terminalId);
    },
  };
}
