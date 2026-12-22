/**
 * 二进制转换小工具：`Uint8Array` → 独立 `ArrayBuffer`。
 *
 * Obsidian 的 `adapter.writeBinary` / `vault.createBinary` 只接受 ArrayBuffer；
 * 直接传 `bytes.buffer` 会把底层更大的内存一起写进去（子数组场景会写错内容），
 * 必须只拷贝视图覆盖的字节区间。
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
