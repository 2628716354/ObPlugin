/**
 * 桌面端 Node 能力（fs / os / path / child_process / process）的唯一获取入口。
 *
 * `getNodeRequire()` 只负责拿到 require；这里把它包装成带类型的 NodeApi，
 * 移动端返回 null。原来 ACP 运行时（wiki/runtime/node.ts）自己定义了一份，
 * AnyToMd 又各自声明 require 结果的类型，统一上提到 core。
 */
import { getNodeRequire } from "./node";

export interface DirentLike {
  name: string;
  isDirectory(): boolean;
}

export interface NodeApi {
  fs: {
    existsSync(path: string): boolean;
    mkdirSync(path: string, options: { recursive: boolean }): void;
    readFileSync(path: string): Uint8Array;
    writeFileSync(path: string, data: Uint8Array): void;
    readdirSync(path: string, options: { withFileTypes: true }): DirentLike[];
    unlinkSync(path: string): void;
    chmodSync?(path: string, mode: number): void;
    rmSync(path: string, options: { recursive: boolean; force: boolean }): void;
    renameSync(from: string, to: string): void;
  };
  os: {
    platform(): string;
    arch(): string;
    homedir(): string;
  };
  path: {
    join(...parts: string[]): string;
    dirname(path: string): string;
  };
  childProcess: {
    execFileSync(
      file: string,
      args: string[],
      options?: { encoding?: string; timeout?: number },
    ): string;
    spawn(
      file: string,
      args: string[],
      options: { cwd: string; env: Record<string, string | undefined> },
    ): {
      stdout: { on(event: string, handler: (...args: unknown[]) => void): void };
      stderr: { on(event: string, handler: (...args: unknown[]) => void): void };
      on(event: string, handler: (...args: unknown[]) => void): void;
      kill(): void;
    };
  };
  process: {
    env: Record<string, string | undefined>;
  };
}

export function nodeApi(): NodeApi | null {
  const require = getNodeRequire();
  if (!require) return null;
  try {
    return {
      fs: require("fs") as NodeApi["fs"],
      os: require("os") as NodeApi["os"],
      path: require("path") as NodeApi["path"],
      childProcess: require("child_process") as NodeApi["childProcess"],
      process: require("process") as NodeApi["process"],
    };
  } catch {
    return null;
  }
}
