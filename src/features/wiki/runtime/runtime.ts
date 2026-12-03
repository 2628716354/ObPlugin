/**
 * ACP 运行时管理（桌面端）：安装、检测、卸载、启动与测试。
 *
 * 运行时目录：`~/.obplugin/runtime/<id>`，不写进 Vault。
 * - claude-code：官方独立二进制（zip / tar.gz）
 * - deepseek-harness：便携 Node + npm 安装 @deepseek-ai/dsh
 */
import { unzipSync } from "fflate";
import type { LLMModuleSettings } from "../../../core/settings/config";
import { AcpClient } from "../llm/acp/client";
import type { AcpLaunchConfig } from "../llm/acp/launch";
import { getNodeRequire } from "../llm/acp/transport";
import type { AcpClientHost } from "../llm/acp/types";
import {
  ACP_RUNTIME_VERSION,
  DSH_PACKAGE,
  DSH_VERSION,
  NPM_REGISTRIES,
  buildRuntimeEnv,
  getRuntimeDefinition,
  nodeDownloadUrls,
  nodeExecutableName,
  npmCliPath,
  resolveNodeAsset,
  resolveRuntimeAsset,
  runtimeDownloadUrls,
  runtimeExecutableName,
} from "./agent";
import { downloadFromMirrors, type DownloadProgress } from "./download";

export type RuntimeState = "unsupported" | "not-installed" | "installed";
export type RuntimeSource = "managed" | "official" | "path";

export interface RuntimeStatus {
  id: string;
  state: RuntimeState;
  version?: string;
  executable?: string;
  /** 安装来源：插件自装 / 官方桌面客户端内置 / 系统 PATH */
  source?: RuntimeSource;
  /** 打开目录时定位到这里 */
  directory?: string;
  detail: string;
}

export interface InstallCallbacks {
  /** 阶段文案或 npm 输出 */
  onText?: (text: string) => void;
  /** 下载进度（字节） */
  onDownload?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}

interface DirentLike {
  name: string;
  isDirectory(): boolean;
}

interface NodeApi {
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

function nodeApi(): NodeApi | null {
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

function isMusl(fs: NodeApi["fs"]): boolean {
  try {
    return fs.existsSync("/etc/alpine-release");
  } catch {
    return false;
  }
}

/** 运行时根目录：~/.obplugin/runtime/<id> */
export function runtimeBase(id: string): string | null {
  const node = nodeApi();
  if (!node) return null;
  return node.path.join(node.os.homedir(), ".obplugin", "runtime", id);
}

function claudeDir(node: NodeApi): string {
  return node.path.join(node.os.homedir(), ".obplugin", "runtime", "claude-code", ACP_RUNTIME_VERSION);
}

function dshRoot(node: NodeApi): string {
  return node.path.join(node.os.homedir(), ".obplugin", "runtime", "deepseek-harness");
}

function dshNodeDir(node: NodeApi): string {
  return node.path.join(dshRoot(node), "node");
}

function dshBinJs(node: NodeApi): string {
  return node.path.join(
    dshRoot(node),
    "dsh",
    "node_modules",
    "@deepseek-ai",
    "dsh",
    "lib",
    "bin.js",
  );
}

function fileExists(fs: NodeApi["fs"], filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

function readText(fs: NodeApi["fs"], filePath: string): string | null {
  try {
    return new TextDecoder().decode(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

interface DetectedDsh {
  executable: string;
  directory: string;
  version?: string;
}

let officialCache: { at: number; value: DetectedDsh | null } | null = null;

/**
 * 检测官方 DeepSeek Harness 桌面客户端。
 * 它自带 `resources/runtime/cli/bin/dsh.cmd`（Windows），可直接作为 ACP 运行时。
 */
function detectOfficialDsh(node: NodeApi): DetectedDsh | null {
  const now = Date.now();
  if (officialCache && now - officialCache.at < 60_000) return officialCache.value;

  const platform = node.os.platform();
  const roots: string[] = [];

  if (platform === "win32") {
    for (const hive of ["HKCU", "HKLM"]) {
      try {
        const output = node.childProcess.execFileSync(
          "reg.exe",
          [
            "query",
            `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall`,
            "/s",
            "/f",
            "DeepSeek Harness",
          ],
          { encoding: "utf8", timeout: 8000 },
        );
        for (const line of String(output).split(/\r?\n/)) {
          const location = line.match(/InstallLocation\s+REG_SZ\s+(.+)$/i);
          if (location) {
            roots.push(location[1].trim());
            continue;
          }

          // 官方安装器不一定写 InstallLocation，用 DisplayIcon / UninstallString 反推
          const icon = line.match(/DisplayIcon\s+REG_SZ\s+(.+)$/i);
          if (icon) {
            const iconPath = icon[1].trim().replace(/,\d+$/, "");
            roots.push(node.path.dirname(iconPath));
            continue;
          }

          const uninstall = line.match(/UninstallString\s+REG_SZ\s+"([^"]+)"/i);
          if (uninstall) roots.push(node.path.dirname(uninstall[1]));
        }
      } catch {
        /* 注册表项不存在 */
      }
    }
    const local = node.process.env.LOCALAPPDATA;
    if (local) {
      roots.push(node.path.join(local, "Programs", "DeepSeek Harness"));
      roots.push(node.path.join(local, "Programs", "DeepSeekHarness"));
    }
  } else if (platform === "darwin") {
    roots.push("/Applications/DeepSeek Harness.app/Contents/Resources");
  }

  let result: DetectedDsh | null = null;
  for (const root of roots) {
    const runtimeRoot =
      platform === "win32" ? node.path.join(root, "resources", "runtime") : root;
    const executable = node.path.join(
      runtimeRoot,
      "cli",
      "bin",
      platform === "win32" ? "dsh.cmd" : "dsh",
    );
    if (!fileExists(node.fs, executable)) continue;

    let version: string | undefined;
    const runtimeJson = readText(node.fs, node.path.join(runtimeRoot, "primary-runtime", "runtime.json"));
    if (runtimeJson) {
      try {
        const parsed = JSON.parse(runtimeJson) as { desktopVersion?: unknown };
        if (typeof parsed.desktopVersion === "string") version = parsed.desktopVersion;
      } catch {
        /* 版本文件损坏时只显示“官方客户端” */
      }
    }

    result = { executable, directory: root, version };
    break;
  }

  officialCache = { at: now, value: result };
  return result;
}

/** 检测系统 PATH 里的 dsh（例如 npm install -g @deepseek-ai/dsh） */
function detectPathDsh(node: NodeApi): DetectedDsh | null {
  const platform = node.os.platform();
  const names =
    platform === "win32" ? ["dsh.cmd", "dsh.exe", "dsh.bat"] : ["dsh"];
  const env = node.process.env;
  const pathValue = env.PATH ?? env.Path ?? "";
  const separator = platform === "win32" ? ";" : ":";

  for (const dir of pathValue.split(separator)) {
    if (!dir) continue;
    for (const name of names) {
      const executable = node.path.join(dir, name);
      if (fileExists(node.fs, executable)) return { executable, directory: dir };
    }
  }
  return null;
}

/** 在根目录及一级子目录中查找可执行文件 */
function findExecutable(
  fs: NodeApi["fs"],
  path: NodeApi["path"],
  root: string,
  name: string,
): string | null {
  try {
    const direct = path.join(root, name);
    if (fs.existsSync(direct)) return direct;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const nested = path.join(root, entry.name, name);
      if (fs.existsSync(nested)) return nested;
    }
  } catch {
    /* 目录不存在 */
  }
  return null;
}

export function getRuntimeStatus(id = "claude-code"): RuntimeStatus {
  const node = nodeApi();
  if (!node) return { id, state: "unsupported", detail: "仅桌面端支持" };

  const definition = getRuntimeDefinition(id);
  if (!definition) {
    return { id, state: "unsupported", detail: `未知运行时：${id}` };
  }
  if (!definition.installable) {
    return { id, state: "unsupported", detail: "即将支持" };
  }

  const platform = node.os.platform();
  const arch = node.os.arch();

  if (id === "deepseek-harness") {
    const executable = node.path.join(dshNodeDir(node), nodeExecutableName(platform));
    if (node.fs.existsSync(executable) && node.fs.existsSync(dshBinJs(node))) {
      return {
        id,
        state: "installed",
        version: DSH_VERSION,
        executable,
        source: "managed",
        directory: dshRoot(node),
        detail: `已安装 v${DSH_VERSION}`,
      };
    }

    const official = detectOfficialDsh(node);
    if (official) {
      return {
        id,
        state: "installed",
        version: official.version,
        executable: official.executable,
        source: "official",
        directory: official.directory,
        detail: `已检测到官方客户端${official.version ? ` v${official.version}` : ""}`,
      };
    }

    const pathDsh = detectPathDsh(node);
    if (pathDsh) {
      return {
        id,
        state: "installed",
        executable: pathDsh.executable,
        source: "path",
        directory: pathDsh.directory,
        detail: "已检测到系统 dsh",
      };
    }

    return { id, state: "not-installed", detail: `尚未安装（${definition.approxSize}）` };
  }

  const asset = resolveRuntimeAsset(platform, arch, isMusl(node.fs));
  if (!asset) return { id, state: "unsupported", detail: `暂不支持 ${platform}/${arch}` };

  const executable = findExecutable(
    node.fs,
    node.path,
    claudeDir(node),
    runtimeExecutableName(platform),
  );
  if (executable) {
    return {
      id,
      state: "installed",
      version: ACP_RUNTIME_VERSION,
      executable,
      source: "managed",
      directory: node.path.dirname(executable),
      detail: `已安装 v${ACP_RUNTIME_VERSION}`,
    };
  }
  return { id, state: "not-installed", detail: `尚未安装（${definition.approxSize}）` };
}

export async function installRuntime(
  id: string,
  callbacks: InstallCallbacks = {},
): Promise<RuntimeStatus> {
  const node = nodeApi();
  if (!node) throw new Error("仅桌面端支持：当前环境无法安装运行时");

  if (id === "deepseek-harness") {
    await installDeepSeekHarness(node, callbacks);
  } else {
    await installClaude(node, callbacks);
  }

  const status = getRuntimeStatus(id);
  if (status.state !== "installed") {
    throw new Error("安装完成，但没有找到可执行文件");
  }
  callbacks.onText?.(status.detail);
  return status;
}

async function installClaude(node: NodeApi, callbacks: InstallCallbacks): Promise<void> {
  const platform = node.os.platform();
  const asset = resolveRuntimeAsset(platform, node.os.arch(), isMusl(node.fs));
  if (!asset) throw new Error(`暂不支持当前平台：${platform}/${node.os.arch()}`);

  const dir = claudeDir(node);
  node.fs.mkdirSync(dir, { recursive: true });
  const archivePath = node.path.join(dir, asset.file);

  try {
    callbacks.onText?.("正在下载 Claude Code 运行时…");
    await downloadFromMirrors(runtimeDownloadUrls(asset), archivePath, {
      onProgress: callbacks.onDownload,
      signal: callbacks.signal,
    });
    callbacks.onText?.("正在解压运行时…");
    extractArchive(node, archivePath, dir, asset.format);
  } finally {
    removeQuietly(node, archivePath);
  }
}

async function installDeepSeekHarness(node: NodeApi, callbacks: InstallCallbacks): Promise<void> {
  const platform = node.os.platform();
  const asset = resolveNodeAsset(platform, node.os.arch());
  if (!asset) throw new Error(`暂不支持当前平台：${platform}/${node.os.arch()}`);

  const root = dshRoot(node);
  node.fs.mkdirSync(root, { recursive: true });
  const archivePath = node.path.join(root, asset.file);

  try {
    callbacks.onText?.(`正在下载 Node ${asset.file}…`);
    await downloadFromMirrors(nodeDownloadUrls(asset), archivePath, {
      onProgress: callbacks.onDownload,
      signal: callbacks.signal,
    });

    callbacks.onText?.("正在解压 Node 运行时…");
    extractArchive(node, archivePath, root, asset.format);

    const extracted = node.path.join(root, asset.folder);
    if (!node.fs.existsSync(extracted)) {
      throw new Error(`解压后未找到 Node 目录：${asset.folder}`);
    }
    const target = dshNodeDir(node);
    node.fs.rmSync(target, { recursive: true, force: true });
    node.fs.renameSync(extracted, target);
  } finally {
    removeQuietly(node, archivePath);
  }

  callbacks.onText?.("正在安装 DeepSeek Harness（npm 依赖较多，请稍候）…");
  await installDshPackage(node, callbacks);
}

async function installDshPackage(node: NodeApi, callbacks: InstallCallbacks): Promise<void> {
  const platform = node.os.platform();
  const nodeExe = node.path.join(dshNodeDir(node), nodeExecutableName(platform));
  const npmCli = node.path.join(dshNodeDir(node), npmCliPath(platform));
  const appDir = node.path.join(dshRoot(node), "dsh");

  if (!node.fs.existsSync(nodeExe)) throw new Error("便携 Node 安装失败：缺少 node 可执行文件");
  if (!node.fs.existsSync(npmCli)) throw new Error("便携 Node 安装失败：缺少 npm");

  let lastError: Error | null = null;
  for (const registry of NPM_REGISTRIES) {
    try {
      await runNpmInstall(node, nodeExe, npmCli, appDir, registry, callbacks);
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      callbacks.onText?.(`镜像 ${registry} 失败，尝试下一个源…`);
    }
  }
  throw lastError ?? new Error("npm 安装失败");
}

function runNpmInstall(
  node: NodeApi,
  nodeExe: string,
  npmCli: string,
  appDir: string,
  registry: string,
  callbacks: InstallCallbacks,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (callbacks.signal?.aborted) {
      reject(new Error("已取消安装"));
      return;
    }

    const child = node.childProcess.spawn(
      nodeExe,
      [
        npmCli,
        "install",
        `${DSH_PACKAGE}@${DSH_VERSION}`,
        "--prefix",
        appDir,
        "--registry",
        registry,
        "--no-audit",
        "--no-fund",
        "--loglevel",
        "error",
      ],
      { cwd: dshRoot(node), env: node.process.env },
    );

    const onText = (chunk: unknown): void => {
      const text = String(chunk).trim();
      if (text) callbacks.onText?.(text.slice(0, 300));
    };
    child.stdout.on("data", onText);
    child.stderr.on("data", onText);

    const onAbort = (): void => {
      try {
        child.kill();
      } catch {
        /* 进程可能已退出 */
      }
      reject(new Error("已取消安装"));
    };
    callbacks.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (...args) => {
      callbacks.signal?.removeEventListener("abort", onAbort);
      reject(args[0] as Error);
    });
    child.on("exit", (...args) => {
      callbacks.signal?.removeEventListener("abort", onAbort);
      const code = Number(args[0]);
      if (code === 0) resolve();
      else reject(new Error(`npm 安装失败（退出码 ${code}）`));
    });
  });
}

function extractArchive(
  node: NodeApi,
  archivePath: string,
  dest: string,
  format: "zip" | "tar.gz",
): void {
  // 优先用系统 tar（Windows 10+ / macOS / Linux 自带），避免大文件解压占内存
  try {
    node.childProcess.execFileSync("tar", ["-xf", archivePath, "-C", dest]);
    return;
  } catch {
    if (format === "tar.gz") throw new Error("无法解压 tar.gz：系统缺少 tar");
  }

  const entries = unzipSync(node.fs.readFileSync(archivePath));
  for (const [name, data] of Object.entries(entries)) {
    if (name.startsWith("__MACOSX/")) continue;
    const target = node.path.join(dest, name);
    node.fs.mkdirSync(node.path.dirname(target), { recursive: true });
    node.fs.writeFileSync(target, data);
    if (!name.endsWith(".exe")) node.fs.chmodSync?.(target, 0o755);
  }
}

function removeQuietly(node: NodeApi, filePath: string): void {
  try {
    if (node.fs.existsSync(filePath)) node.fs.unlinkSync(filePath);
  } catch {
    /* 清理失败不影响使用 */
  }
}

export function uninstallRuntime(id: string): void {
  const node = nodeApi();
  if (!node) throw new Error("仅桌面端支持");
  const dir = id === "deepseek-harness" ? dshRoot(node) : claudeDir(node);
  node.fs.rmSync(dir, { recursive: true, force: true });
}

/** 已安装运行时的目录；未安装时返回预期的安装位置 */
export function getRuntimeDirectory(id: string): string | null {
  const node = nodeApi();
  if (!node) return null;

  const status = getRuntimeStatus(id);
  if (status.state === "installed" && status.directory) return status.directory;
  return id === "deepseek-harness" ? dshRoot(node) : claudeDir(node);
}

/** 在系统文件管理器中打开安装目录 */
export function openRuntimeDirectory(id: string): Promise<void> {
  const node = nodeApi();
  if (!node) return Promise.reject(new Error("仅桌面端支持"));

  const dir = getRuntimeDirectory(id);
  if (!dir) return Promise.reject(new Error("无法获取安装目录"));
  if (!node.fs.existsSync(dir)) return Promise.reject(new Error("安装目录不存在"));

  const platform = node.os.platform();
  const command = platform === "win32" ? "explorer.exe" : platform === "darwin" ? "open" : "xdg-open";

  return new Promise((resolve, reject) => {
    const child = node.childProcess.spawn(command, [dir], { cwd: dir, env: node.process.env });
    child.on("error", (...args) => reject(args[0] as Error));
    // 文件管理器是常驻进程，spawn 成功即可认为已打开
    setTimeout(resolve, 300);
  });
}

/** 由运行时 + 当前模型配置生成启动参数；runtimeId 可覆盖全局选择 */
export function buildAgentLaunch(llm: LLMModuleSettings, runtimeId?: string): AcpLaunchConfig {
  const id = runtimeId || llm.runtimeId || "claude-code";
  const status = getRuntimeStatus(id);
  if (status.state === "unsupported") throw new Error(status.detail);
  if (status.state !== "installed" || !status.executable) {
    throw new Error("请先在设置面板安装所选 ACP 运行时");
  }

  if (id === "deepseek-harness") {
    const node = nodeApi();
    if (!node) throw new Error("仅桌面端支持");
    const env = buildRuntimeEnv(llm, id);

    // 插件自装：便携 Node + dsh 的 bin.js
    if (status.source === "managed") {
      return {
        command: status.executable,
        args: [dshBinJs(node), "--profile", "acp"],
        env,
        timeoutMs: llm.acp.timeoutMs,
      };
    }

    // 官方客户端内置的 dsh.cmd / 系统 PATH 的 dsh
    if (node.os.platform() === "win32") {
      return {
        command: node.process.env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", `"${status.executable}" --profile acp`],
        env,
        timeoutMs: llm.acp.timeoutMs,
        verbatimArgs: true,
      };
    }
    return {
      command: status.executable,
      args: ["--profile", "acp"],
      env,
      timeoutMs: llm.acp.timeoutMs,
    };
  }

  return {
    command: status.executable,
    args: [],
    env: buildRuntimeEnv(llm, id),
    timeoutMs: llm.acp.timeoutMs,
  };
}

const TEST_HOST: AcpClientHost = {
  readFile: async (request) => {
    throw new Error(`测试模式不读取文件：${request.path}`);
  },
  writeFile: async (request) => {
    throw new Error(`测试模式不写入文件：${request.path}`);
  },
  requestPermission: async () => ({ outcome: "cancelled" }),
};

/** 启动一次 ACP 握手；DeepSeek Harness 会额外发一条最小真实请求 */
export async function testRuntime(llm: LLMModuleSettings): Promise<string> {
  const id = llm.runtimeId || "claude-code";
  const launch = buildAgentLaunch(llm);
  const node = nodeApi();
  const cwd = node?.os.homedir() ?? ".";

  const client = await AcpClient.start({
    launch: { ...launch, timeoutMs: 60_000 },
    cwd,
    host: TEST_HOST,
    onStderr: (text) => console.warn("[obplugin] ACP 测试:", text.trim()),
  });

  try {
    if (id === "deepseek-harness") {
      const sessionId = await client.newSession(cwd);
      for await (const update of client.prompt(sessionId, "请只回复：OK")) {
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          (update as { content?: { text?: string } }).content?.text
        ) {
          break;
        }
      }
    }
    const status = getRuntimeStatus(id);
    return `ACP 连接成功（${status.detail}）`;
  } finally {
    client.close();
  }
}
