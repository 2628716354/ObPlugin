/**
 * 「仓库快速切换」功能入口。
 *
 * 桌面端接管 Obsidian 内置的仓库切换：点一下目标仓库 → 把它的窗口搬到当前位置并显示，
 * 当前仓库窗口只隐藏不关闭，视觉上像原地切换且不重新加载。
 *
 * 实现依赖 undocumented 的 Electron IPC（vault-open）与 @electron/remote，
 * 拿不到能力时静默降级为 Obsidian 原生行为。移动端不注册任何补丁。
 */
import { Platform } from "obsidian";
import type { FeatureHost, FeatureModule, FeatureRegistration } from "../../core/feature";
import { writeClipboardText } from "../../core/ui/clipboard";
import { getElectronBridge } from "./bridge";
import { VaultSwitchController } from "./controller";
import { openVaultPicker } from "./picker-modal";
import { vaultSwitchCard } from "./settings-card";

import { Notice } from "../../core/ui/notice";
/** 当前 controller（供命令与设置面板调用；停用时清空） */
let controller: VaultSwitchController | null = null;

/** 功能当前是否真正可用（桌面端且拿到了 Electron 能力） */
let available = false;

/** 主动打开仓库选择器 */
export function openVaultSwitchPicker(): void {
  if (!controller || !available) {
    new Notice("仓库切换功能未启用，或当前设备不支持（仅桌面端）", 4000);
    return;
  }
  openVaultPicker(controller);
}

/** 供设置面板显示的运行状态 */
export function vaultSwitchStatus(): string {
  if (!Platform.isDesktopApp) return "仅桌面端可用";
  if (!available) return "未取得 Electron 能力，切换走 Obsidian 原生行为";
  return `已接管仓库切换（共 ${controller?.listVaults().length ?? 0} 个仓库）`;
}

/** 诊断信息：定位出问题时一键把现场复制走 */
export async function copyVaultSwitchDiagnostics(): Promise<void> {
  if (!controller || !available) {
    new Notice("仓库切换功能未启用，没有诊断信息", 4000);
    return;
  }
  const text = controller.describe();
  const copied = await writeClipboardText(text);
  if (copied) {
    new Notice("仓库切换诊断信息已复制到剪贴板", 4000);
  } else {
    new Notice(`仓库切换诊断信息：\n${text}`, 12000);
  }
  console.warn("[obplugin] 仓库切换诊断", text);
}

function register(plugin: FeatureHost): FeatureRegistration {
  // 移动端不 patch，也不注册命令，避免暴露无效入口
  if (!Platform.isDesktopApp) {
    return { dispose: () => undefined };
  }

  const bridge = getElectronBridge();
  if (!bridge?.ipcRenderer || !bridge.remote) {
    // 能力缺失：不接管，保持 Obsidian 原生切换；仍注册命令给出明确提示
    available = false;
    const fallback = plugin.addCommand({
      id: "vault-switch-picker",
      name: "快速切换仓库（当前设备不支持）",
      callback: () => openVaultSwitchPicker(),
    });
    return {
      dispose: () => plugin.removeCommand(fallback.id),
    };
  }

  const version = plugin.manifest.version;
  const instance = new VaultSwitchController({
    app: plugin.app,
    bridge,
    version,
    notify: (message, duration) => new Notice(message, duration ?? 5000),
    // 用 warn 而非 debug：Chromium 控制台默认过滤 debug，诊断日志要能看到。
    // 带版本号：多窗口各自跑一份插件实例，靠它一眼分辨是旧窗口/旧实例还是新 bug。
    log: (message) => console.warn(`[obplugin] 仓库切换 v${version}`, message),
    // 保存原始 sendSync：控制器内部调 vault-open / vault-list 时走它，避免被自己的补丁重入
    rawSendSync: bridge.ipcRenderer.sendSync.bind(bridge.ipcRenderer),
  });
  const enabled = instance.install();
  controller = instance;
  available = enabled;

  const pickerCommand = plugin.addCommand({
    id: "vault-switch-picker",
    name: "快速切换仓库（原地切换）",
    callback: () => openVaultPicker(instance),
  });

  const diagnoseCommand = plugin.addCommand({
    id: "vault-switch-diagnose",
    name: "仓库切换：复制诊断信息",
    callback: () => void copyVaultSwitchDiagnostics(),
  });

  return {
    dispose: () => {
      plugin.removeCommand(pickerCommand.id);
      plugin.removeCommand(diagnoseCommand.id);
      instance.dispose();
      if (controller === instance) controller = null;
      available = false;
    },
  };
}

export const vaultSwitchFeature: FeatureModule = {
  id: "vault-switch",
  name: "仓库快速切换",
  register,
  settingsCard: vaultSwitchCard,
};
