/**
 * 通用格式化：全项目唯一的体积文案实现。
 *
 * 之前 clean-images 的 `formatBytes` 与 trash-explorer 的 `formatSize` 各写了一份，
 * 输出格式一致但单位表与边界处理不同（前者支持 TB，后者把负数归零）。
 * 统一为 1024 进制：B 取整，KB 及以上保留一位小数，非有限值或负数按 0 处理。
 */

const FILE_SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** 字节数 → 人类可读文案，如 `512 B` / `2.0 KB` / `5.0 MB` */
export function formatFileSize(bytes: number): string {
  const size = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let value = size;
  let index = 0;
  while (value >= 1024 && index < FILE_SIZE_UNITS.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${index === 0 ? Math.round(value) : value.toFixed(1)} ${FILE_SIZE_UNITS[index]}`;
}
