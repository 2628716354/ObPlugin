#!/usr/bin/env node
/**
 * 发布脚本：一条命令完成
 *   构建 → 升版本 → 提交 → 打 tag → 并发推 Gitee / GitHub
 *   随后立即返回；GitHub Release 创建、附件上传与 jsDelivr 刷新由后台子进程继续完成
 *
 * 插件自更新走 Gitee raw 下载、版本检测取四源最大版本，推送完成即可更新；
 * Release 附件（供 BRAT / 手动下载）与 jsDelivr 缓存不阻塞发版，日志见 .release-bg.log。
 *
 * 用法：
 *   npm run release                      # 按提交类型自动判定（feat → minor，BREAKING → major，其余 patch）
 *   npm run release -- --bump patch      # 强制 patch
 *   npm run release -- --bump minor      # 强制 minor
 *   npm run release -- --bump major      # 强制 major
 *   npm run release -- --version 1.2.0   # 指定版本号
 *   npm run release -- --no-bump         # 用当前版本重新发版（补传附件）
 *   npm run release -- --skip-build      # 跳过构建（不推荐，产物可能与源码不一致）
 *
 * GitHub Token（classic PAT 勾选 repo，或 fine-grained 勾选 Contents 读写）读取顺序：
 *   1. 环境变量 GITHUB_TOKEN
 *   2. 项目根目录 .gh-token 文件（已在 .gitignore 中，不会被提交）
 *
 * 可用环境变量：
 *   GITHUB_REPO     GitHub 仓库地址，默认 https://github.com/2628716354/ObPlugin.git
 *   GITEE_REMOTE    Gitee 远程名，默认 origin
 *   GITHUB_REMOTE   GitHub 远程名，默认 github
 *   GITHUB_PROXY    github.com 的 HTTP 代理（如 http://127.0.0.1:7897）；
 *                   不设置时读取 git config http.https://github.com.proxy
 *
 * 说明：国内网络下 github.com 常被重置，但 api.github.com 通常直连可用，
 * 因此 git 推送走代理 + Token，Release 创建/附件上传走 GitHub API。
 */
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFile, spawn, spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bumpVersion, decideBump } from "./version-policy.mjs";

// Node 的 fetch 会读 HTTPS_PROXY 等环境变量。WorkBuddy / CodeBuddy 会话可能注入一条
// 指向本地服务代理（127.0.0.1:58344）的 HTTPS_PROXY，那条代理不通 github，会让所有
// GitHub API 请求 ConnectTimeoutError。脚本内部的 API 一律直连（api.github.com 可直连），
// git push / curl 上传各自显式走 resolveGithubProxy() 的代理，不依赖这些环境变量。
for (const key of [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
]) {
  delete process.env[key];
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GITEE_REMOTE = process.env.GITEE_REMOTE || "origin";
const GITHUB_REMOTE = process.env.GITHUB_REMOTE || "github";
const GITHUB_REPO = process.env.GITHUB_REPO || "https://github.com/2628716354/ObPlugin.git";
const RELEASE_ASSETS = ["main.js", "manifest.json", "styles.css"];
/** 后台附件同步：子进程环境标识 + 锁 / 日志文件（均已 gitignore，不会弄脏工作区） */
const BG_ENV = "OBPLUGIN_RELEASE_ASSETS_ONLY";
const BG_LOCK_FILE = ".release-bg.json";
const BG_LOG_FILE = ".release-bg.log";
const API_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "obsidian-plugin-release",
};

function log(message) {
  console.log(`[release] ${message}`);
}

/** 已完成的发布阶段；失败时用于告知停在哪、怎么续跑 */
const progress = [];
const scriptStartedAt = Date.now();
let currentPhase = { name: "", startedAt: scriptStartedAt };

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 进入下一阶段：先结算上一阶段耗时，再输出新阶段标题 */
function step(name) {
  const now = Date.now();
  if (currentPhase.name) {
    const duration = now - currentPhase.startedAt;
    log(`✓ ${currentPhase.name}（${formatDuration(duration)}）`);
  }
  progress.push(name);
  currentPhase = { name, startedAt: now };
  log(`▶ ${name}`);
}

/** 结算最后一个阶段（用于结尾打印总耗时） */
function finishSteps() {
  if (!currentPhase.name) return;
  const duration = Date.now() - currentPhase.startedAt;
  log(`✓ ${currentPhase.name}（${formatDuration(duration)}）`);
  currentPhase = { name: "", startedAt: Date.now() };
}

function resumeHint() {
  if (progress.length === 0) return "";
  return [
    "",
    `已完成阶段：${progress.join(" → ")}`,
    "继续方式：",
    "  1. 先 git status 确认工作区状态（版本文件已改动但未提交时，先提交或还原）",
    "  2. 执行 npm run release -- --no-bump 重试：不升版本号，补推 main/tag、补建 Release、补传附件",
  ].join("\n");
}

function fail(message) {
  console.error(`\n[release] 失败：${message}${resumeHint()}\n`);
  if (process.env[BG_ENV] === "1") markBackgroundFailed(message);
  process.exit(1);
}

function bgLockPath() {
  return join(projectRoot, BG_LOCK_FILE);
}

function bgLogPath() {
  return join(projectRoot, BG_LOG_FILE);
}

function readBackgroundLock() {
  try {
    const parsed = JSON.parse(readFileSync(bgLockPath(), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeBackgroundLock(state) {
  writeFileSync(bgLockPath(), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function markBackgroundFailed(message) {
  try {
    const current = readBackgroundLock() ?? {};
    writeBackgroundLock({
      ...current,
      status: "failed",
      error: message,
      finishedAt: new Date().toISOString(),
    });
  } catch {
    /* 锁写入失败不影响退出码；日志里仍有完整报错 */
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/**
 * 上一轮后台附件同步若还在跑，先等它结束；若已失败 / 进程消失，记录警告并清掉锁。
 * 同一 Release 的附件只能由一个进程改（连续发版或 --no-bump 重发时可能重叠）。
 */
async function settlePendingBackground() {
  const lock = readBackgroundLock();
  if (!lock) return;
  const tag = lock.tag ?? "?";
  if (lock.status === "failed") {
    log(`警告：上次后台附件同步未完成（${tag}：${lock.error ?? "见日志"}），日志：${BG_LOG_FILE}`);
    rmSync(bgLockPath(), { force: true });
    return;
  }
  if (!isProcessAlive(lock.pid)) {
    log(`警告：上次后台附件同步进程已不在（${tag}，pid ${lock.pid ?? "?"}，可能被中断）；日志：${BG_LOG_FILE}`);
    rmSync(bgLockPath(), { force: true });
    return;
  }
  log(`上次后台附件同步仍在进行（${tag}，pid ${lock.pid}），等待其完成后再继续…`);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
    if (!existsSync(bgLockPath())) {
      log("上一次后台附件同步已完成");
      return;
    }
    const current = readBackgroundLock();
    if (!current || current.status === "failed" || !isProcessAlive(current.pid)) break;
  }
  const remaining = readBackgroundLock();
  if (remaining) {
    fail(
      `上一次后台附件同步未在 90 秒内完成（${remaining.tag ?? "?"}，日志：${BG_LOG_FILE}），` +
        "请先查看日志 / 等待完成后再发版",
    );
  }
}

/** 解析命令行参数 */
function parseArgs(argv) {
  const options = { bump: "auto", version: "", noBump: false, skipBuild: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bump") options.bump = argv[++i] ?? "";
    else if (arg.startsWith("--bump=")) options.bump = arg.slice("--bump=".length);
    else if (arg === "--version") options.version = argv[++i] ?? "";
    else if (arg.startsWith("--version=")) options.version = arg.slice("--version=".length);
    else if (arg === "--no-bump") options.noBump = true;
    else if (arg === "--skip-build") options.skipBuild = true;
    else fail(`未知参数：${arg}`);
  }
  if (!["auto", "patch", "minor", "major"].includes(options.bump)) {
    fail(`--bump 只支持 auto / patch / minor / major，收到：${options.bump}`);
  }
  return options;
}

/** 执行命令并把输出直接透传到终端 */
function run(command, args) {
  const result = spawnSync(command, args, { cwd: projectRoot, stdio: "inherit" });
  if (result.error) fail(`无法执行 ${command}：${result.error.message}`);
  return result.status ?? 1;
}

/** 执行命令并返回标准输出 */
function capture(command, args) {
  const result = spawnSync(command, args, { cwd: projectRoot, encoding: "utf8" });
  if (result.error) fail(`无法执行 ${command}：${result.error.message}`);
  if (result.status !== 0) fail(`${command} ${args.join(" ")} 执行失败\n${result.stderr || ""}`);
  return (result.stdout ?? "").trim();
}

/** 异步执行命令并收集输出（用于互不依赖的远端探测并发执行） */
function execAsync(command, args, options = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      command,
      args,
      { cwd: projectRoot, encoding: "utf8", ...options },
      (error, stdout, stderr) => {
        resolvePromise({ error, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

/** 自上个 tag 以来的提交（subject + body），交给 version-policy 判定版本位 */
function commitsSinceLastTag() {
  const described = spawnSync("git", ["describe", "--tags", "--abbrev=0", "HEAD"], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  const lastTag = described.status === 0 ? described.stdout.trim() : "";
  const range = lastTag ? [`${lastTag}..HEAD`] : ["-50"];
  const result = spawnSync("git", ["log", "--pretty=format:%s%x1f%b%x1e", ...range], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  if (result.status !== 0) return [];
  return (result.stdout || "")
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject = "", body = ""] = entry.split("\x1f");
      return { subject: subject.trim(), body: body.trim() };
    });
}

function readGithubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  const tokenPath = join(projectRoot, ".gh-token");
  if (existsSync(tokenPath)) return readFileSync(tokenPath, "utf8").trim();
  return "";
}

function tokenHint() {
  return [
    "缺少 GitHub Token，无法创建 Release。任选一种方式配置：",
    "  1) 设置环境变量：$env:GITHUB_TOKEN = \"ghp_xxx\"（仅当前窗口有效）",
    "  2) 新建文件 " + join(projectRoot, ".gh-token") + "，内容只放 Token",
    "  3) 永久写入用户环境变量：setx GITHUB_TOKEN \"ghp_xxx\"",
    "Token 需要 repo 权限（fine-grained Token 勾选 Contents: Read and write）。",
    "创建地址：https://github.com/settings/tokens",
  ].join("\n");
}

/** 保证存在 GitHub 远程，返回其地址 */
function ensureGithubRemote() {
  const existing = spawnSync("git", ["remote", "get-url", GITHUB_REMOTE], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  if (existing.status === 0 && existing.stdout.trim()) return existing.stdout.trim();
  log(`未找到 ${GITHUB_REMOTE} 远程，自动添加：${GITHUB_REPO}`);
  if (run("git", ["remote", "add", GITHUB_REMOTE, GITHUB_REPO]) !== 0) {
    fail("添加 GitHub 远程仓库失败");
  }
  return GITHUB_REPO;
}

function parseRepoSlug(url) {
  const cleaned = url.replace(/\.git$/, "").replace(/\/+$/, "");
  const match = /github\.com[:/]+([^/]+)\/([^/]+)$/.exec(cleaned);
  if (!match) fail(`无法从地址解析 owner/repo：${url}`);
  return { owner: match[1], repo: match[2] };
}

/** 从 `git ls-remote --heads` 输出中取指定分支的 SHA，取不到返回空串 */
function parseRemoteHead(stdout, ref) {
  const line = (stdout || "")
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item.endsWith(`\t${ref}`) || item.endsWith(` ${ref}`));
  return line ? line.split(/\s+/)[0] : "";
}

/** maybeAncestor 是否为 descendant 的祖先（对象必须已在本地） */
function isAncestor(maybeAncestor, descendant) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", maybeAncestor, descendant], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  return result.status === 0;
}

/** 本地对象库是否已有该提交（远端 SHA 通常就是本地历史里的旧提交，无需每次都 fetch） */
function hasLocalCommit(sha) {
  const result = spawnSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  return result.status === 0;
}

/**
 * 发布前预检双远端可达（带超时），并确认远端 main 没有领先本地。
 * 先在本地就把「网络 / 代理 / 仓库地址」问题暴露出来，避免推完 Gitee 才发现 GitHub 不通，
 * 留下版本号已升、双仓库不一致的半成品状态。
 *
 * 同时拦住「远端已有新提交」的情况：多个会话 / 多台机器共同开发时，
 * 远端可能已被别人推到更高版本。若不提前检查，脚本会先升版本号再被 push 拒绝，
 * 本地留下一个已升版本但没发出去的半成品（还会误建本地 tag）。
 */
async function checkRemotes() {
  ensureGithubRemote();
  const headSha = capture("git", ["rev-parse", "HEAD"]);

  // 两个远端的 ls-remote 互不依赖，并发探测（原先串行等一次 GitHub 握手）
  const probes = await Promise.all(
    [
      { remote: GITEE_REMOTE, label: "Gitee（origin）" },
      { remote: GITHUB_REMOTE, label: "GitHub（github）" },
    ].map(async ({ remote, label }) => ({
      remote,
      label,
      result: await execAsync("git", ["ls-remote", "--heads", remote], { timeout: 15000 }),
    })),
  );

  for (const { remote, label, result } of probes) {
    const proxyHint =
      remote === GITHUB_REMOTE
        ? 'GitHub 需要代理时可设置：$env:GITHUB_PROXY = "http://127.0.0.1:7897"'
        : "";
    if (result.error) {
      const detail = (result.stderr || "").trim();
      fail(
        `${label} 不可达：${result.error.message}${detail ? `\n${detail}` : ""}` +
          (proxyHint ? `\n${proxyHint}` : ""),
      );
    }
    // execFile 非零退出也走 error（error.code 为退出码 / 信号），上面已统一拦截
    log(`${label} 可达`);

    const remoteMain = parseRemoteHead(result.stdout, "refs/heads/main");
    if (!remoteMain) {
      log(`${label} 尚无 main 分支，跳过领先检查`);
      continue;
    }
    if (remoteMain === headSha) {
      log(`${label} 与本地一致`);
      continue;
    }

    // 本地没有该对象时才 fetch；正常发版时远端 main 就是本地历史里的旧提交，可跳过网络拉取
    if (!hasLocalCommit(remoteMain)) {
      const fetched = spawnSync("git", ["fetch", "--quiet", remote, "refs/heads/main"], {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 60000,
      });
      if (fetched.status !== 0) {
        log(`警告：无法从 ${label} 取回 main（跳过领先检查）`);
        continue;
      }
    }

    if (isAncestor(remoteMain, headSha)) {
      log(`${label} 落后本地，可正常快进推送`);
      continue;
    }
    if (isAncestor(headSha, remoteMain)) {
      fail(
        `${label} 领先本地：远端已有新提交（${remoteMain.slice(0, 7)}），直接发版会被拒绝。\n` +
          `请先同步再发版：\n  git pull --rebase ${remote} main\n` +
          "若是其他会话刚发布过，合并后要保留对方功能、重新构建 main.js，再按新版本号发版（不要回退版本号）。",
      );
    }
    fail(
      `${label} 与本地已分叉（远端 ${remoteMain.slice(0, 7)}）。\n` +
        `请先 git fetch ${remote} 并把本地改动 rebase 到 ${remote}/main 之上，解决冲突后重新构建，再发版。`,
    );
  }
}

/** github.com 的代理：优先环境变量，其次 git config */
function resolveGithubProxy() {
  if (process.env.GITHUB_PROXY) return process.env.GITHUB_PROXY.trim();
  const configured = spawnSync("git", ["config", "--get", "http.https://github.com.proxy"], {
    cwd: projectRoot,
    encoding: "utf8",
  });
  return configured.status === 0 ? configured.stdout.trim() : "";
}

/** 用 Token 方式推送到 GitHub，避免凭据管理器弹窗 */
function githubPushArgs(token, refs) {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  const args = ["-c", `http.https://github.com.extraheader=AUTHORIZATION: basic ${basic}`];
  const proxy = resolveGithubProxy();
  if (proxy) args.push("-c", `http.https://github.com.proxy=${proxy}`);
  return [...args, "push", GITHUB_REMOTE, ...refs];
}

/**
 * 并发推送：输出照常透传，但错误信息只取 stdout/stderr/退出码。
 * 不能打印 error.message —— execFile 的 message 含完整命令行（GitHub 推送参数里有 token）。
 */
async function pushRemoteAsync(label, args, hint = "") {
  const startedAt = Date.now();
  const result = await execAsync("git", args, {
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const output = [result.stdout, result.stderr]
    .map((text) => (text || "").trim())
    .filter(Boolean)
    .join("\n");
  if (output) console.log(output);
  if (result.error) {
    const exit = result.error.code ?? result.error.signal ?? "?";
    return {
      ok: false,
      label,
      elapsed: Date.now() - startedAt,
      detail: `退出码 ${exit}${(result.stderr || "").trim() ? `\n${(result.stderr || "").trim()}` : ""}`,
      hint,
    };
  }
  return { ok: true, label, elapsed: Date.now() - startedAt };
}

/** api.github.com 直连偶发 ConnectTimeout，回退到 curl + 已配置的 github 代理 */
function githubApiViaProxy(token, method, path, body) {
  const proxy = resolveGithubProxy();
  if (!proxy) return null;
  const configPath = join(projectRoot, `.obplugin-curl-${process.pid}-${Date.now()}.cfg`);
  try {
    const config = [
      `url = "https://api.github.com${path}"`,
      'header = "Accept: application/vnd.github+json"',
      'header = "X-GitHub-Api-Version: 2022-11-28"',
      `header = "Authorization: Bearer ${token}"`,
      ...(body ? ['header = "Content-Type: application/json"'] : []),
    ].join("\n");
    // token 只写进 0600 的临时配置，不进进程列表；body 走 stdin
    writeFileSync(configPath, config, { mode: 0o600 });
    const args = [
      "-sS", "--fail-with-body", "-w", "\n%{http_code}",
      "--config", configPath, "-x", proxy,
      ...(method === "GET" ? [] : ["-X", method]),
      ...(body ? ["--data-binary", "@-"] : []),
    ];
    const result = spawnSync("curl", args, {
      input: body ? JSON.stringify(body) : "",
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    const raw = result.stdout || "";
    const cut = raw.lastIndexOf("\n");
    const text = cut >= 0 ? raw.slice(0, cut) : raw;
    const status = Number(cut >= 0 ? raw.slice(cut + 1).trim() : NaN);
    if (!Number.isFinite(status) || status < 200 || status >= 300) {
      const error = new Error(
        `GitHub API ${method} ${path} 经代理失败（HTTP ${Number.isFinite(status) ? status : "?"}）：${text.slice(0, 300)}${result.stderr || ""}`,
      );
      error.status = status;
      throw error;
    }
    return text ? JSON.parse(text) : {};
  } finally {
    rmSync(configPath, { force: true });
  }
}

async function githubApi(token, method, path, body) {
  let text;
  try {
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        ...API_HEADERS,
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const raw = await response.text();
      let parsed = {};
      try {
        parsed = raw ? JSON.parse(raw) : {};
      } catch {
        parsed = { raw };
      }
      const error = new Error(
        `GitHub API ${method} ${path} 失败（${response.status}）：${parsed.message || raw}`,
      );
      error.status = response.status;
      error.data = parsed;
      throw error;
    }
    text = await response.text();
  } catch (error) {
    // 只有网络层失败才走代理；HTTP 4xx/5xx 要保持原状态给调用方（如 422 复用 Release）
    if (error.status) throw error;
    log(`GitHub API ${method} ${path} 直连失败，尝试代理通道`);
    const proxied = githubApiViaProxy(token, method, path, body);
    if (!proxied) throw error;
    return proxied;
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

/** 创建 Release；已存在同一 tag 时复用 */
async function ensureRelease(token, owner, repo, tag, body) {
  try {
    return await githubApi(token, "POST", `/repos/${owner}/${repo}/releases`, {
      tag_name: tag,
      name: tag,
      body,
      draft: false,
      prerelease: false,
    });
  } catch (error) {
    if (error.status !== 422) throw error;
    log(`Release ${tag} 已存在，改为更新附件`);
    return githubApi(token, "GET", `/repos/${owner}/${repo}/releases/tags/${tag}`);
  }
}

/** 走 curl + git config 代理上传（uploads.github.com 直连被重置时的回退通道）。
 *  token 经 curl --config 的 stdin 传入，不落在命令行 / 进程列表里。 */
function uploadAssetViaProxy(token, url, uploadName, data) {
  const proxy = resolveGithubProxy();
  if (!proxy) return null;
  const tmp = join(projectRoot, `.obplugin-upload-${process.pid}-${Date.now()}.bin`);
  writeFileSync(tmp, data);
  try {
    const config = [
      `url = "${url}"`,
      'header = "Accept: application/vnd.github+json"',
      'header = "X-GitHub-Api-Version: 2022-11-28"',
      `header = "Authorization: Bearer ${token}"`,
      'header = "Content-Type: application/octet-stream"',
      `upload-file = "${tmp.replace(/\\/g, "/")}"`,
    ].join("\n");
    const result = spawnSync(
      "curl",
      ["-sS", "--fail-with-body", "-w", "\n%{http_code}", "--config", "-", "-x", proxy],
      { input: config, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    if (result.error) throw result.error;
    const raw = result.stdout || "";
    const cut = raw.lastIndexOf("\n");
    const body = cut >= 0 ? raw.slice(0, cut) : raw;
    const status = Number(cut >= 0 ? raw.slice(cut + 1).trim() : NaN);
    if (result.status !== 0 || !Number.isFinite(status) || status < 200 || status >= 300) {
      throw new Error(
        `经代理上传 ${uploadName} 失败（HTTP ${Number.isFinite(status) ? status : "?"}）：${body.slice(0, 300)}${result.stderr || ""}`,
      );
    }
    const created = body ? JSON.parse(body) : {};
    log(`已上传附件 ${uploadName}（${data.length} 字节，经代理）`);
    return created;
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function uploadAsset(token, owner, repo, releaseId, uploadName, data) {
  const url = `https://uploads.github.com/repos/${owner}/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(uploadName)}`;
  // 直连优先：uploads.github.com 时通时不通，直连可用时最快且不依赖代理状态。
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        ...API_HEADERS,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
      },
      body: data,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}：${(await response.text()).slice(0, 300)}`);
    const created = await response.json().catch(() => ({}));
    log(`已上传附件 ${uploadName}（${data.length} 字节，直连）`);
    return created;
  } catch (error) {
    log(`直连上传 ${uploadName} 失败（${error.message}），尝试代理通道`);
  }
  // 回退：走 git config 代理（token 经 stdin，不进进程列表）
  const created = uploadAssetViaProxy(token, url, uploadName, data);
  if (!created) {
    throw new Error(`上传附件 ${uploadName} 失败：直连不通且未配置代理`);
  }
  return created;
}

async function renameAsset(token, owner, repo, assetId, name) {
  return githubApi(token, "PATCH", `/repos/${owner}/${repo}/releases/assets/${assetId}`, { name });
}

const STAGING_SUFFIX = ".uploading";

/**
 * 同步附件（准原子）：
 *   预检本地文件 → 以 .uploading 暂存名上传全部新内容 → 删除同名旧附件 → 重命名暂存附件。
 *
 * 不能「逐个 先删旧再传新」：任一文件上传失败就会留下缺 main.js 的 Release，
 * BRAT 直接装不了。新内容全部就位之前，正式附件始终保持可用。
 * 重命名失败时用已校验的字节直接补传正式名，保证最终附件完整。
 */
async function syncAssets(token, owner, repo, releaseId, { assetRef = "" } = {}) {
  // 0) 预检：产物齐全且非空，此阶段完全不动 Release。
  //    后台子进程从发布 tag 读取（git show），避免等待期间工作区被改动导致传错内容。
  const payloads = [];
  for (const fileName of RELEASE_ASSETS) {
    let data;
    if (assetRef) {
      const result = spawnSync("git", ["show", `${assetRef}:${fileName}`], {
        cwd: projectRoot,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.status !== 0 || !result.stdout || result.stdout.length === 0) {
        if (fileName === "styles.css" && result.status !== 0) continue; // 早期版本可没有样式文件
        fail(`无法从 ${assetRef} 读取 ${fileName}，请确认 tag 内容完整`);
      }
      data = result.stdout;
    } else {
      const filePath = join(projectRoot, fileName);
      if (!existsSync(filePath)) {
        if (fileName === "styles.css") continue; // 早期版本可没有样式文件
        fail(`缺少 ${fileName}，请先执行 npm run build`);
      }
      data = readFileSync(filePath);
      if (data.length === 0) fail(`${fileName} 为空，请先执行 npm run build`);
    }
    payloads.push({ fileName, data });
  }

  const assetPath = `/repos/${owner}/${repo}/releases/assets`;
  const assets = await githubApi(token, "GET", `/repos/${owner}/${repo}/releases/${releaseId}/assets`);

  // 1) 清掉上次中断留下的暂存附件
  for (const asset of assets.filter((item) => item.name.endsWith(STAGING_SUFFIX))) {
    await githubApi(token, "DELETE", `${assetPath}/${asset.id}`);
  }

  // 2) 新内容全部以暂存名并发上传（正式附件此刻仍完整可用）
  const staged = await Promise.all(
    payloads.map(async ({ fileName, data }) => {
      const uploadName = `${fileName}${STAGING_SUFFIX}`;
      const created = await uploadAsset(token, owner, repo, releaseId, uploadName, data);
      return { fileName, data, id: created?.id };
    }),
  );

  // 3) 全部就位后再删除正式名旧附件
  for (const { fileName } of payloads) {
    for (const asset of assets.filter((item) => item.name === fileName)) {
      await githubApi(token, "DELETE", `${assetPath}/${asset.id}`);
      log(`已删除旧附件 ${fileName}`);
    }
  }

  // 4) 暂存附件改为正式名。重命名请求可能已生效但响应超时（fetch failed），
  //    这时正式名其实已经存在，直接补传会撞 422 already_exists，所以先回读确认。
  for (const item of staged) {
    let published = false;
    // 重命名成功后 asset id 就是正式附件本身，绝不能再按这个 id 删除；
    // 旧实现在这里无条件清理，结果把刚改好名的 main.js 删掉了。
    let keepAsset = false;
    try {
      if (!item.id) throw new Error("上传响应缺少 asset id");
      await renameAsset(token, owner, repo, item.id, item.fileName);
      published = true;
      keepAsset = true;
      log(`已发布附件 ${item.fileName}`);
    } catch (error) {
      log(`警告：重命名 ${item.fileName} 失败（${error.message}），先回读确认是否已生效`);
      try {
        const current = await githubApi(
          token, "GET", `/repos/${owner}/${repo}/releases/${releaseId}/assets`,
        );
        if (current.some((asset) => asset.name === item.fileName)) {
          published = true;
          keepAsset = true;
          log(`已发布附件 ${item.fileName}（重命名实际已生效）`);
        }
      } catch {
        /* 回读失败就当没生效，走补传 */
      }
      if (!published) {
        log(`正式名仍缺失，改为直接补传 ${item.fileName}`);
        await uploadAsset(token, owner, repo, releaseId, item.fileName, item.data);
        log(`已发布附件 ${item.fileName}（补传）`);
      }
    }
    // 只有重命名没生效、暂存附件仍以 .uploading 存在时才清理；
    // 已改名的 id 属于正式附件，删掉就等于删掉刚发布的 main.js。
    if (item.id && !keepAsset) {
      try {
        await githubApi(token, "DELETE", `${assetPath}/${item.id}`);
      } catch {
        /* 已被重命名 / 不存在都属正常 */
      }
    }
  }

  // 5) 回读校验：正式附件必须齐全且非空，缺一个就报错，别再「发布成功但装不了」
  const finalAssets = await githubApi(
    token, "GET", `/repos/${owner}/${repo}/releases/${releaseId}/assets`,
  );
  for (const { fileName } of payloads) {
    const asset = finalAssets.find(
      (candidate) => candidate.name === fileName && candidate.state === "uploaded" && candidate.size > 0,
    );
    if (!asset) fail(`附件同步后仍缺少 ${fileName}，请检查 Release 资产列表`);
  }
  log(`附件校验通过：${payloads.map((item) => item.fileName).join(" / ")}`);
}

function buildChangelog(previousTag) {
  const args = previousTag
    ? ["log", "--pretty=format:- %s (%h)", `${previousTag}..HEAD`]
    : ["log", "--pretty=format:- %s (%h)", "-20"];
  // changelog 只是 Release 说明，git 读失败不能拖垮附件同步（v1.72.6 实测后台子进程里失败过一次）
  const result = spawnSync("git", args, { cwd: projectRoot, encoding: "utf8" });
  const lines = result.status === 0 ? (result.stdout ?? "").trim() : "";
  if (!lines && result.status !== 0) {
    const detail = result.error?.message || (result.stderr || "").trim() || `退出码 ${result.status}`;
    log(`警告：生成 changelog 失败（${detail}），使用占位说明`);
  }
  return `## 更新内容\n\n${lines || "- 见提交记录"}\n`;
}

/** 构建：tsc 类型检查 + esbuild 打包 */
function build() {
  const tscBin = join(projectRoot, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tscBin)) fail("未安装依赖，请先执行 npm install");
  log("正在构建（tsc + esbuild）…");
  if (run(process.execPath, [tscBin, "-noEmit", "-skipLibCheck"]) !== 0) fail("类型检查失败");
  if (run(process.execPath, [join(projectRoot, "esbuild.config.mjs"), "production"]) !== 0) {
    fail("打包失败");
  }
}

function writeVersionFiles(version, manifest, pkg) {
  manifest.version = version;
  writeFileSync(join(projectRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  pkg.version = version;
  writeFileSync(join(projectRoot, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  const versionsPath = join(projectRoot, "versions.json");
  const versions = existsSync(versionsPath)
    ? JSON.parse(readFileSync(versionsPath, "utf8"))
    : {};
  versions[version] = manifest.minAppVersion;
  writeFileSync(versionsPath, `${JSON.stringify(versions, null, 2)}\n`, "utf8");
  log(`版本号已更新为 ${version}（manifest / package / versions.json）`);
}

/**
 * 通知 jsDelivr 重新拉取 main 分支的 manifest.json，并回读 @main 校验实际版本。
 * 停留旧版本的客户端只读 jsDelivr 的 @main/manifest.json，不刷缓存会一直拿到旧版本号。
 *
 * 注意：GitHub push 刚结束就立刻 purge 时，jsDelivr 解析 @main 可能仍读到旧提交——
 * purge 返回 finished，但 @main 还是旧版本（v1.72.4 实测踩到）。所以每轮 purge 后
 * 回读 @main manifest 比对 expectedVersion，不一致就等 1.5s 重试，直到确认或超时。
 * 失败只警告，不影响发布结果（旧客户端仍可通过 BRAT 手动更新）。
 */
async function purgeJsDelivrCache(owner, repo, expectedVersion, headRef = "HEAD") {
  // jsDelivr 对 @main 还有一层「分支 → commit」解析缓存，只清单个文件不一定生效，
  // 所以文件、目录、当前 commit 三种路径一起清（实测这样才会立刻返回新版本号）。
  const head = capture("git", ["rev-parse", headRef]);
  const urls = [
    `https://purge.jsdelivr.net/gh/${owner}/${repo}@main/manifest.json`,
    `https://purge.jsdelivr.net/gh/${owner}/${repo}@main/`,
  ];
  if (/^[0-9a-f]{7,40}$/.test(head)) {
    urls.push(`https://purge.jsdelivr.net/gh/${owner}/${repo}@${head}/manifest.json`);
  }

  const purgeOnce = async (round) => {
    const outcomes = await Promise.all(
      urls.map(async (url) => {
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          // purge 接口被限流时仍返回 HTTP 200 + status finished，但 paths.*.throttled = true，
          // 实际没有清缓存。必须读响应体，不能只看 HTTP 状态码。
          let payload = null;
          try {
            payload = await response.json();
          } catch {
            payload = null;
          }
          const entries =
            payload && payload.paths && typeof payload.paths === "object"
              ? Object.values(payload.paths)
              : [];
          const limited = entries.find((entry) => entry && entry.throttled === true);
          if (limited) {
            return {
              ok: false,
              throttled: true,
              message: `${url} 被限流（throttlingReset=${limited.throttlingReset ?? "?"}）`,
            };
          }
          return { ok: true, message: url };
        } catch (error) {
          // AbortSignal.timeout 超时是 TimeoutError，不是 AbortError；这里只记日志，无需区分
          return { ok: false, throttled: false, message: `${url}（${error.message}）` };
        }
      }),
    );
    for (const outcome of outcomes) {
      if (outcome.ok) {
        if (round === 1) log(`已刷新 jsDelivr 缓存：${outcome.message}`);
      } else {
        log(`警告：刷新 jsDelivr 缓存失败（${outcome.message}）`);
      }
    }
    return { throttled: outcomes.some((outcome) => outcome.throttled) };
  };

  const deadline = Date.now() + 10_000;
  for (let round = 1; ; round += 1) {
    const purgeResult = await purgeOnce(round);
    if (!expectedVersion) return;
    if (purgeResult.throttled) {
      log("警告：jsDelivr purge 被限流，停止重试（不影响发布；插件检查更新会从 Gitee / GitHub 等其余源取最大版本）");
      return;
    }
    try {
      const response = await fetch(
        `https://cdn.jsdelivr.net/gh/${owner}/${repo}@main/manifest.json`,
        { signal: AbortSignal.timeout(8000), headers: { "Cache-Control": "no-cache" } },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const manifest = await response.json();
      if (manifest.version === expectedVersion) {
        log(
          `jsDelivr 校验通过：@main manifest 版本 ${manifest.version}` +
            (round > 1 ? `（第 ${round} 轮刷新后）` : ""),
        );
        return;
      }
      log(`警告：jsDelivr @main 仍返回 ${manifest.version}（期望 ${expectedVersion}），准备重试`);
    } catch (error) {
      log(`警告：校验 jsDelivr @main manifest 失败（${error.message}），准备重试`);
    }
    if (Date.now() + 1500 > deadline) {
      log("警告：jsDelivr 缓存未在限定时间内确认新版本（不影响发布结果，可稍后手动刷新）");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

/**
 * 后台启动「Release 创建 + 附件同步 + jsDelivr 刷新」：
 * 插件自更新只依赖 Gitee raw 下载与四源最大版本号检测，这两步不阻塞发版返回；
 * 子进程 detached 运行，输出写日志文件，完成自动删锁，失败留锁 + 日志供排查。
 */
function startBackgroundReleaseSync({ owner, repo, tag, version }) {
  const logHeader = `\n===== ObPlugin 后台同步 ${tag} ${new Date().toISOString()} =====\n`;
  appendFileSync(bgLogPath(), logHeader, "utf8");
  const lock = {
    status: "running",
    tag,
    version,
    owner,
    repo,
    pid: null,
    startedAt: new Date().toISOString(),
    logFile: BG_LOG_FILE,
  };
  writeBackgroundLock(lock);

  const fd = openSync(bgLogPath(), "a");
  let child;
  try {
    child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      cwd: projectRoot,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", fd, fd],
      env: {
        ...process.env,
        ...(process.env.OBPLUGIN_DEBUG_BG === "1" ? { OBPLUGIN_RELEASE_SELFTEST: "1" } : {}),
        [BG_ENV]: "1",
        OBPLUGIN_RELEASE_TAG: tag,
        OBPLUGIN_RELEASE_VERSION: version,
        OBPLUGIN_RELEASE_OWNER: owner,
        OBPLUGIN_RELEASE_REPO: repo,
      },
    });
  } finally {
    closeSync(fd);
  }
  if (!child.pid) {
    rmSync(bgLockPath(), { force: true });
    fail(`无法启动后台附件同步进程，请查看日志：${BG_LOG_FILE}`);
  }
  child.on("error", (error) => {
    try {
      appendFileSync(bgLogPath(), `[release] 后台进程启动失败：${error.message}\n`, "utf8");
    } catch {
      /* 日志写不进也只更新锁 */
    }
    markBackgroundFailed(`后台进程启动失败：${error.message}`);
  });
  child.unref();
  lock.pid = child.pid;
  writeBackgroundLock(lock);
  return { pid: child.pid };
}

/** 后台子进程入口：只做 Release 创建 / 附件同步 / jsDelivr 刷新 */
async function runBackgroundSync() {
  try {
    const tag = process.env.OBPLUGIN_RELEASE_TAG || "";
    const version = process.env.OBPLUGIN_RELEASE_VERSION || "";
    const owner = process.env.OBPLUGIN_RELEASE_OWNER || "";
    const repo = process.env.OBPLUGIN_RELEASE_REPO || "";
    if (!tag || !version || !owner || !repo) {
      throw new Error("后台同步缺少 tag / version / owner / repo 环境变量");
    }
    if (process.env.OBPLUGIN_RELEASE_SELFTEST === "1") {
      const r = spawnSync("git", ["--version"], { cwd: projectRoot, encoding: "utf8" });
      const r2 = spawnSync("cmd", ["/c", "echo hi"], { cwd: projectRoot, encoding: "utf8" });
      log(
        `后台自测：argv=${JSON.stringify(process.argv)} pid=${process.pid} ppid=${process.ppid} ` +
          `gitStatus=${r.status} signal=${r.signal} error=${JSON.stringify(r.error ? { code: r.error.code, message: r.error.message } : null)} ` +
          `stdout=${JSON.stringify((r.stdout || "").slice(0, 80))} stderr=${JSON.stringify((r.stderr || "").slice(0, 80))} ` +
          `cmdStatus=${r2.status} cmdErr=${JSON.stringify(r2.error ? r2.error.code : null)} cmdOut=${JSON.stringify((r2.stdout || "").slice(0, 40))}`,
      );
      process.exit(0);
    }
    const token = readGithubToken();
    if (!token) throw new Error(tokenHint());

    log(`后台同步开始：${tag}`);
    const envSummary = {
      NODE_OPTIONS: process.env.NODE_OPTIONS ?? "",
      HTTPS_PROXY: process.env.HTTPS_PROXY ?? "<unset>",
      MSYSTEM: process.env.MSYSTEM ?? "<unset>",
      npm_lifecycle_event: process.env.npm_lifecycle_event ?? "<unset>",
      ComSpec: process.env.ComSpec ?? process.env.COMSPEC ?? "<unset>",
    };
    log(`调试信息：root=${projectRoot} cwd=${process.cwd()} env=${JSON.stringify(envSummary)}`);
    const gitProbe = spawnSync("git", ["--version"], { cwd: projectRoot, encoding: "utf8" });
    log(
      `调试信息：git直连=${gitProbe.status} stderr=${JSON.stringify((gitProbe.stderr || "").slice(0, 200))}`,
    );
    const gitShell = spawnSync("git", ["--version"], { cwd: projectRoot, encoding: "utf8", shell: true });
    const gitCmd = spawnSync("cmd", ["/c", "git --version"], { cwd: projectRoot, encoding: "utf8" });
    const nodeChild = spawnSync(process.execPath, ["-e", "console.log('ok')"], { encoding: "utf8" });
    log(
      `调试信息：shell=${gitShell.status}/${JSON.stringify((gitShell.stderr || "").slice(0, 120))} ` +
        `cmd=${gitCmd.status}/${JSON.stringify((gitCmd.stderr || "").slice(0, 120))} ` +
        `node=${nodeChild.status}/${JSON.stringify((nodeChild.stderr || "").slice(0, 120))}`,
    );
    const previousTag = spawnSync("git", ["describe", "--tags", "--abbrev=0", `${tag}^`], {
      cwd: projectRoot,
      encoding: "utf8",
    });
    if (previousTag.status !== 0) {
      const detail =
        previousTag.error?.message || (previousTag.stderr || "").trim() || `退出码 ${previousTag.status}`;
      log(`警告：无法解析 ${tag} 的上一 tag（${detail}），changelog 改用最近提交`);
    }
    const changelog = buildChangelog(previousTag.status === 0 ? previousTag.stdout.trim() : "");
    step("后台创建 Release 并同步附件 + 刷新 jsDelivr 缓存（并发）");
    const purgeTask = (async () => {
      const startedAt = Date.now();
      await purgeJsDelivrCache(owner, repo, version, tag);
      return Date.now() - startedAt;
    })();
    const release = await ensureRelease(token, owner, repo, tag, changelog);
    const [, purgeDuration] = await Promise.all([
      syncAssets(token, owner, repo, release.id, { assetRef: tag }),
      purgeTask,
    ]);
    log(`jsDelivr 刷新耗时：${formatDuration(purgeDuration)}（与附件上传并行）`);
    finishSteps();
    rmSync(bgLockPath(), { force: true });
    log(`后台同步完成：${tag}（耗时 ${formatDuration(Date.now() - scriptStartedAt)}）`);
    process.exit(0);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[release] 后台同步失败：${message}\n`);
    markBackgroundFailed(message);
    process.exit(1);
  }
}

async function main() {
  if (process.env[BG_ENV] === "1") {
    await runBackgroundSync();
    return;
  }
  if (process.argv.includes("--bgt-selftest")) {
    const idx = process.argv.indexOf("--bgt-selftest");
    const stage = process.argv[idx + 1];
    if (stage && /^[a-z]+$/.test(stage)) {
      if (stage === "build") build();
      if (stage === "remotes") await checkRemotes();
      if (stage === "fullsim") {
        await settlePendingBackground();
        const st = readGithubToken();
        capture("git", ["status", "--porcelain"]);
        await checkRemotes();
        const manifest = JSON.parse(readFileSync(join(projectRoot, "manifest.json"), "utf8"));
        const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
        const version = manifest.version;
        const tag = `v${version}`;
        const tagExists = Boolean(capture("git", ["tag", "--list", tag]));
        build();
        writeVersionFiles(version, manifest, pkg);
        run("git", ["add", "manifest.json", "package.json", "versions.json", "main.js"]);
        const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: projectRoot }).status === 1;
        log(`fullsim: staged=${staged} tagExists=${tagExists}`);
        const [g, gh] = await Promise.all([
          pushRemoteAsync("Gitee", ["push", GITEE_REMOTE, "main", tag]),
          pushRemoteAsync("GitHub", githubPushArgs(st, ["main", tag])),
        ]);
        log(`fullsim push: gitee=${g.ok} github=${gh.ok}`);
      }
      if (stage === "spam") {
        for (let i = 0; i < 16; i += 1) {
          const r = spawnSync("git", ["--version"], { cwd: projectRoot, encoding: "utf8" });
          if (r.status !== 0) log(`父进程第 ${i} 次 git 失败：${r.status}`);
        }
        log("selftest spam 完成 16 次 git 调用");
      }
      if (stage === "write") {
        const manifest = JSON.parse(readFileSync(join(projectRoot, "manifest.json"), "utf8"));
        const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
        writeVersionFiles(manifest.version, manifest, pkg);
        run("git", ["add", "manifest.json", "package.json", "versions.json", "main.js"]);
        const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: projectRoot }).status === 1;
        log(`selftest write: staged=${staged} tagExists=${Boolean(capture("git", ["tag", "--list", `v${manifest.version}`]))}`);
      }
      if (stage === "realpush") {
        const st = readGithubToken();
        ensureGithubRemote();
        const [a, b] = await Promise.all([
          pushRemoteAsync("Gitee", ["push", GITEE_REMOTE, "main"]),
          pushRemoteAsync("GitHub", githubPushArgs(st, ["main"])),
        ]);
        log(`realpush: gitee=${a.ok} github=${b.ok}`);
      }
      if (stage === "push") {
        const st = readGithubToken();
        ensureGithubRemote();
        const [a, b] = await Promise.all([
          pushRemoteAsync("Gitee", ["push", "--dry-run", GITEE_REMOTE, "main"]),
          pushRemoteAsync("GitHub", githubPushArgs(st, ["--dry-run", "main"])),
        ]);
        log(`dry-run push: gitee=${a.ok} github=${b.ok}`);
      }
      if (stage === "commit") {
        const st = capture("git", ["status", "--porcelain"]);
        log(`selftest commit 前置：${st || "clean"}`);
      }
    }
    if (process.argv.includes("--delay")) await new Promise((resolvePromise) => setTimeout(resolvePromise, 9000));
    process.env.OBPLUGIN_RELEASE_SELFTEST = "1";
    const bg = startBackgroundReleaseSync({
      owner: "2628716354",
      repo: "ObPlugin",
      tag: "v1.72.8",
      version: "1.72.8",
    });
    console.log("selftest spawned", bg.pid);
    return;
  }

  // 上一轮后台附件同步若尚未结束，先等它 / 记录上次失败，避免并发改同一个 Release
  await settlePendingBackground();

  const options = parseArgs(process.argv.slice(2));

  // 1) Token 提前校验，避免推完才失败
  step("检查 Token 与工作区");
  const token = readGithubToken();
  if (!token) fail(tokenHint());

  // 2) 工作区必须干净，保证 tag 指向的内容与 Release 一致
  const dirty = capture("git", ["status", "--porcelain"]);
  if (dirty) fail(`工作区有未提交的改动，请先 git commit：\n${dirty}`);

  // 2.5) 双远端预检：网络 / 代理不可用时提前失败，别推到一半才发现
  step("预检双远端可达");
  await checkRemotes();

  // 3) 计算新版本号
  const manifest = JSON.parse(readFileSync(join(projectRoot, "manifest.json"), "utf8"));
  const pkg = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8"));
  if (manifest.version !== pkg.version) {
    fail(`manifest.json(${manifest.version}) 与 package.json(${pkg.version}) 版本不一致`);
  }

  let version;
  if (options.version) {
    if (!/^\d+\.\d+\.\d+$/.test(options.version)) fail("--version 需要形如 1.2.3");
    version = options.version;
  } else if (options.noBump) {
    version = manifest.version;
  } else if (options.bump === "auto") {
    const decision = decideBump(commitsSinceLastTag());
    version = bumpVersion(manifest.version, decision.kind);
    log(`自动判定版本位：${decision.kind}（${decision.reason}），${manifest.version} → ${version}`);
  } else {
    version = bumpVersion(manifest.version, options.bump);
    log(`手动指定版本位：${options.bump}，${manifest.version} → ${version}`);
  }

  const tag = `v${version}`;
  const tagExists = Boolean(capture("git", ["tag", "--list", tag]));
  if (tagExists && !options.noBump) {
    fail(`tag ${tag} 已存在。若确认要重发，请加 --no-bump`);
  }

  // 4) 构建
  if (options.skipBuild) {
    log("跳过构建（--skip-build）");
  } else {
    step("构建（tsc + esbuild）");
    build();
  }
  if (!existsSync(join(projectRoot, "main.js"))) fail("缺少 main.js，构建可能失败");

  // 5) 升版本并提交
  step("升版本并提交");
  writeVersionFiles(version, manifest, pkg);
  run("git", ["add", "manifest.json", "package.json", "versions.json", "main.js"]);
  const staged = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: projectRoot }).status === 1;
  if (staged) {
    if (run("git", ["commit", "-m", `chore(release): ${tag}`]) !== 0) fail("提交失败");
  } else {
    log("版本号与构建产物无变化，跳过提交");
  }

  // 6) 打 tag
  step("创建 git tag");
  if (!tagExists) {
    if (run("git", ["tag", "-a", tag, "-m", `Release ${tag}`]) !== 0) fail("创建 tag 失败");
    log(`已创建 tag ${tag}`);
  }

  // 7) 并发推送 Gitee（沿用现有凭据）与 GitHub（Token + 可选代理）
  const githubUrl = ensureGithubRemote();

  step(`推送 Gitee（${GITEE_REMOTE}）+ GitHub（${GITHUB_REMOTE}）（并发）`);
  // 两者互不依赖；main 与 tag 合并为一次 push，少一次连接握手
  const [giteePush, githubPush] = await Promise.all([
    pushRemoteAsync("Gitee", ["push", GITEE_REMOTE, "main", tag]),
    pushRemoteAsync(
      "GitHub",
      githubPushArgs(token, ["main", tag]),
      `若提示连接被重置，请确认代理可用：\n  $env:GITHUB_PROXY = "http://127.0.0.1:7897"`,
    ),
  ]);
  const pushFailures = [giteePush, githubPush].filter((result) => !result.ok);
  if (pushFailures.length > 0) {
    fail(
      pushFailures
        .map((result) => {
          const remoteText = result.label === "Gitee" ? `（${GITEE_REMOTE}）` : `（${GITHUB_REMOTE}）`;
          return (
            `推送 main / ${tag} 到 ${result.label}${remoteText} 失败（${formatDuration(result.elapsed)}）：${result.detail}` +
            (result.hint ? `\n${result.hint}` : "")
          );
        })
        .join("\n"),
    );
  }
  log(`推送耗时：Gitee ${formatDuration(giteePush.elapsed)}，GitHub ${formatDuration(githubPush.elapsed)}`);

  // 8) GitHub Release 创建、附件上传与 jsDelivr 刷新交给后台进程：
  //    插件检测更新靠四源取最大版本（Gitee raw 等已随推送生效）、自更新下载走 Gitee raw，
  //    不依赖 Release 附件，所以发版可以立即返回（失败只留日志与锁，下次发版会提示）。
  const { owner, repo } = parseRepoSlug(githubUrl);
  step("启动后台同步 Release 附件与 jsDelivr 缓存");
  const background = startBackgroundReleaseSync({ owner, repo, tag, version });
  finishSteps();

  log(`发布完成：${tag}（总耗时 ${formatDuration(Date.now() - scriptStartedAt)}）`);
  console.log(`\nGitee ：https://gitee.com/goodzs/ObPlugin`);
  console.log(`GitHub：https://github.com/${owner}/${repo}`);
  console.log(`Release：https://github.com/${owner}/${repo}/releases/tag/${tag}`);
  console.log(
    `\n后台同步：pid ${background.pid ?? "?"}，日志 ${BG_LOG_FILE}（成功后锁文件自动清除）`,
  );
  console.log(
    `插件面板现已可通过 Gitee raw 检测并下载 ${tag}；` +
      `后台若失败，日志会给出续跑方式（npm run release -- --no-bump）。`,
  );
  console.log(`\nBRAT 安装：Obsidian → BRAT → Add Beta plugin → 输入 ${owner}/${repo}\n`);
}

main().catch((error) => fail(error.message));
