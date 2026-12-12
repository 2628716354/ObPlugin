/**
 * ACP 运行时门面：保持既有 import 路径不变。
 *
 * 实现已按职责拆开：
 * - `node.ts`    Node 抽象、路径助手、解压校验
 * - `detect.ts`  自装 / 官方客户端 / 系统 PATH 三种来源的状态检测
 * - `install.ts` 下载、镜像回退、npm 安装、卸载与打开目录
 * - `launch.ts`  启动参数生成与连通性测试
 */
export { checkRuntimeUpdate, getRuntimeStatus } from "./detect";
export type { RuntimeSource, RuntimeState, RuntimeStatus, RuntimeUpdateInfo } from "./detect";
export {
  getRuntimeDirectory,
  installRuntime,
  openRuntimeDirectory,
  uninstallRuntime,
} from "./install";
export type { InstallCallbacks } from "./install";
export { buildAgentLaunch, testRuntime } from "./launch";
export { isSafeArchiveEntry } from "./node";
