/**
 * ACP 启动配置：把设置面板里的字符串解析成 spawn 参数。
 *
 * 支持双引号 / 单引号包裹的参数，以及每行一条的 KEY=VALUE 环境变量。
 */

export interface AcpLaunchConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  timeoutMs: number;
  /** Windows 下让 cmd.exe 自行解析参数（用于 .cmd 启动器，避免引号被转义） */
  verbatimArgs?: boolean;
}

/** 按空白拆分参数，引号内的空白不拆分；不处理转义，保持可预期 */
export function splitArgs(input: string): string[] {
  const result: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let hasToken = false;

  for (const char of input) {
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        result.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (hasToken) result.push(current);
  return result;
}

/** 解析多行 KEY=VALUE；忽略空行与 # 注释 */
export function parseEnv(input: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (key) env[key] = value;
  }
  return env;
}

export function buildLaunchConfig(input: {
  command: string;
  args: string;
  env: string;
  timeoutMs: number;
}): AcpLaunchConfig {
  return {
    command: input.command.trim(),
    args: splitArgs(input.args),
    env: parseEnv(input.env),
    timeoutMs: input.timeoutMs,
  };
}
