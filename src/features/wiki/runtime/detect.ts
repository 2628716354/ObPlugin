/**
 * ACP 运行时状态检测：插件自装 / 官方桌面客户端 / 系统 PATH 三种来源。
 * 纯 Node 逻辑，不依赖 obsidian；桌面端限制由 nodeApi() 守卫。
 */
import {
  ACP_RUNTIME_VERSION,
  DSH_VERSION,
  getRuntimeDefinition,
  nodeExecutableName,
  resolveRuntimeAsset,
  runtimeExecutableName,
} from "./agent";
import {
  claudeDir,
  dshBinJs,
  dshNodeDir,
  dshRoot,
  fileExists,
  findExecutable,
  isMusl,
  nodeApi,
  readText,
  type NodeApi,
} from "./node";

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
