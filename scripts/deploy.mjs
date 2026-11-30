#!/usr/bin/env node
/**
 * 本地部署脚本：构建插件并复制到 Obsidian Vault 的 .obsidian/plugins/<插件id>/
 *
 * 用法：
 *   npm run deploy                              # 使用上次记住的 Vault 路径
 *   npm run deploy -- --vault "D:\\MyVault"      # 指定 Vault
 *   npm run deploy -- --vault "D:\\MyVault" --skip-build
 *   set OBSIDIAN_VAULT=D:\\MyVault && npm run deploy   # 也可用环境变量
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = join(projectRoot, ".deploy-vault");

/** 解析命令行参数 */
function parseArgs(argv) {
  const options = { vault: "", skipBuild: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--vault" || arg === "-v") {
      options.vault = argv[++i] ?? "";
    } else if (arg.startsWith("--vault=")) {
      options.vault = arg.slice("--vault=".length);
    } else if (arg === "--skip-build") {
      options.skipBuild = true;
    }
  }
  return options;
}

/** Vault 路径优先级：--vault > 环境变量 > 上次记录 */
function resolveVaultPath(cliVault) {
  if (cliVault) return cliVault.trim();
  if (process.env.OBSIDIAN_VAULT) return process.env.OBSIDIAN_VAULT.trim();
  if (existsSync(configPath)) return readFileSync(configPath, "utf8").trim();
  return "";
}

function fail(message) {
  console.error(`\n[deploy] 失败：${message}\n`);
  process.exit(1);
}

function main() {
  const options = parseArgs(process.argv.slice(2));

  // 1) 读取 manifest，确认插件 id / 名称
  const manifestPath = join(projectRoot, "manifest.json");
  if (!existsSync(manifestPath)) fail("找不到 manifest.json，请在插件工程根目录运行");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!manifest.id) fail("manifest.json 缺少 id 字段");

  // 2) 确定 Vault 路径
  let vaultPath = resolveVaultPath(options.vault);
  if (!vaultPath) {
    fail(
      '请指定 Obsidian Vault 路径，例如：\n' +
        '  npm run deploy -- --vault "D:\\MyVault"',
    );
  }
  vaultPath = resolve(vaultPath);

  if (!existsSync(vaultPath) || !statSync(vaultPath).isDirectory()) {
    fail(`Vault 路径不存在：${vaultPath}`);
  }
  if (!existsSync(join(vaultPath, ".obsidian"))) {
    fail(`该目录不是 Obsidian Vault（缺少 .obsidian 文件夹）：${vaultPath}`);
  }

  // 记住路径，下次直接 npm run deploy
  writeFileSync(configPath, vaultPath, "utf8");

  // 3) 构建（tsc 类型检查 + esbuild 打包）
  //    直接调用 node 执行本地依赖里的可执行文件，避免 Windows 下 npm.cmd 的 shell 限制
  if (!options.skipBuild) {
    const tscBin = join(projectRoot, "node_modules", "typescript", "bin", "tsc");
    const esbuildConfig = join(projectRoot, "esbuild.config.mjs");
    if (!existsSync(tscBin)) fail("未安装依赖，请先执行 npm install");

    console.log("[deploy] 正在构建（tsc + esbuild）…");

    const typecheck = spawnSync(process.execPath, [tscBin, "-noEmit", "-skipLibCheck"], {
      cwd: projectRoot,
      stdio: "inherit",
    });
    if (typecheck.status !== 0) fail("类型检查失败，请查看上方错误信息");

    const bundle = spawnSync(process.execPath, [esbuildConfig, "production"], {
      cwd: projectRoot,
      stdio: "inherit",
    });
    if (bundle.status !== 0) fail("打包失败，请查看上方错误信息");
  }

  // 4) 复制产物到插件目录
  const targetDir = join(vaultPath, ".obsidian", "plugins", manifest.id);
  mkdirSync(targetDir, { recursive: true });

  const requiredFiles = ["main.js", "manifest.json"];
  const optionalFiles = ["styles.css"];

  for (const file of requiredFiles) {
    const source = join(projectRoot, file);
    if (!existsSync(source)) fail(`缺少 ${file}，请先执行 npm run build`);
    copyFileSync(source, join(targetDir, file));
    console.log(`[deploy] 已复制 ${file}`);
  }
  for (const file of optionalFiles) {
    const source = join(projectRoot, file);
    if (existsSync(source)) {
      copyFileSync(source, join(targetDir, file));
      console.log(`[deploy] 已复制 ${file}`);
    }
  }

  console.log(`\n[deploy] 安装完成：${targetDir}`);
  console.log("下一步：");
  console.log("  1. Obsidian → 设置 → 第三方插件 → 关闭安全模式");
  console.log(`  2. 在已安装插件中启用「${manifest.name}」`);
  console.log("  3. 若插件已启用，命令面板执行 Reload app without saving 加载新版本");
  console.log("");
}

main();
