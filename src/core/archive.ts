/**
 * 桌面端压缩包解压（zip 走 fflate，tar.gz 优先系统 tar）。
 *
 * 所有条目名来自外部下载包，写入前必须经 `isSafeArchiveEntry` 校验（Zip Slip 防护），
 * 这条规则在 ACP 运行时与 AnyToMd 转换器安装之间共用。
 */
import { unzipSync } from "fflate";
import type { NodeApi } from "./node-api";
import { isSafeArchiveEntry } from "./paths";

/** 把 zip 解压到 dest：跳过 __MACOSX 与目录条目，保留可执行位（.exe 除外） */
export function extractZipToDirectory(node: NodeApi, archivePath: string, dest: string): void {
  const entries = unzipSync(node.fs.readFileSync(archivePath));
  for (const [name, data] of Object.entries(entries)) {
    if (name.startsWith("__MACOSX/") || name.endsWith("/")) continue;
    if (!isSafeArchiveEntry(name)) {
      throw new Error(`压缩包包含不安全的路径，已中止解压：${name}`);
    }
    const target = node.path.join(dest, name);
    node.fs.mkdirSync(node.path.dirname(target), { recursive: true });
    node.fs.writeFileSync(target, data);
    if (!name.endsWith(".exe")) node.fs.chmodSync?.(target, 0o755);
  }
}

/** 解压 zip / tar.gz 到 dest：先试系统 tar（大文件不必整包进内存），失败再按格式降级 */
export function extractArchive(
  node: NodeApi,
  archivePath: string,
  dest: string,
  format: "zip" | "tar.gz",
): void {
  try {
    node.childProcess.execFileSync("tar", ["-xf", archivePath, "-C", dest]);
    return;
  } catch {
    if (format === "tar.gz") throw new Error("无法解压 tar.gz：系统缺少 tar");
  }
  extractZipToDirectory(node, archivePath, dest);
}
