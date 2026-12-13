/**
 * 「悬浮编辑器」设置卡片：窗口尺寸、打开模式、钉住 / 聚焦与关闭行为。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";

function switchRow(title: string, tip: string | string[], model: string): string {
  return settingRow({
    title,
    tip,
    inline: true,
    control: `<label class="obplugin-switch">
        <input type="checkbox" x-model="${model}" x-on:change="persistHoverEditor" />
        <span class="obplugin-slider"></span>
      </label>`,
  });
}

export function hoverEditorSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "hover-editor",
    title: "悬浮编辑器",
    desc: "悬停双链时直接打开可编辑的悬浮窗口，可钉住、拖动、缩放",
    help: [
      "悬停笔记里的 [[双链]] 时，用真正的编辑器替代 Obsidian 自带的只读预览：窗内可直接修改并保存，支持补全、搜索与快捷键",
      "标题栏可拖动；窗口四边与四角都能拖动缩放；图钉在左上角，钉住后窗口常驻，再点一次取消钉住",
      "未钉住的窗口在指针离开、点击窗口外部或按 Esc 时关闭；标题栏右侧三个按钮分别是「显示 / 隐藏文档头」「停靠到工作区」「关闭」：显示文档头后窗内会出现 Obsidian 原生的返回 / 前进、面包屑与「更多」菜单，用起来和真实文档窗口一致；停靠则把这枚真实标签页直接挪进主区域，滚动位置、撤销历史与未保存内容都保留",
      "每次悬停都会新开一个窗口，同一篇笔记也可以同时开多个对照；超过「最多窗口」时优先关掉最早的未钉住窗口",
      "把一个窗口文档头左上角的拖拽图标拖到另一个悬浮窗的左 / 右 / 上 / 下边缘，两个小窗会分成两栏并保持浮动预览形态；拖拽时主界面不会出现分栏预览阴影，需要进入主区域请用标题栏的「停靠到工作区」",
      "命令面板：「悬浮编辑器：把当前笔记打开为悬浮窗」可在不悬停时直接打开；「关闭全部悬浮窗」一键清理",
      "需要 Obsidian 的 Page Preview 核心插件保持启用（设置 → 核心插件 → 页面预览）；弹窗（popout）窗口内暂不接管",
      "编辑模式下沿用原生预览的触发方式：默认需要按住 Ctrl / Cmd 再悬停（阅读视图直接悬停即可）；不想按修饰键可在「设置 → 页面预览」里关掉对应来源的「需要 Ctrl/Cmd」",
      "本功能依赖 Obsidian 内部接口（Page Preview 的 onLinkHover、WorkspaceSplit / createLeafInParent），升级后若不生效，关闭本功能即可完全退回原生悬浮预览",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-settings-rows">
      ${settingRow({
        title: "默认宽度",
        inline: true,
        tip: ["新窗口的初始宽度，单位 px，范围 360~1200", "窗口右下角可随时缩放；超出屏幕时会自动收缩"],
        control: `<input
        class="obplugin-input"
        type="number"
        min="360"
        max="1200"
        step="10"
        x-model="hoverWidth"
        x-on:change="persistHoverEditor"
      />`,
      })}
      ${settingRow({
        title: "默认高度",
        inline: true,
        tip: ["新窗口的初始高度，单位 px，范围 260~1000", "超出屏幕高度时会自动收缩到可用范围"],
        control: `<input
        class="obplugin-input"
        type="number"
        min="260"
        max="1000"
        step="10"
        x-model="hoverHeight"
        x-on:change="persistHoverEditor"
      />`,
      })}
      ${settingRow({
        title: "打开模式",
        inline: true,
        tip: [
          "实时预览：默认可编辑模式，适合一边看一边改",
          "阅读视图：只读，适合对照引用内容；可点标题栏的「停靠到工作区」转成原生标签页再编辑",
        ],
        control: `<select class="dropdown" x-model="hoverMode" x-on:change="persistHoverEditor">
        <option value="source">实时预览（可编辑）</option>
        <option value="preview">阅读视图</option>
      </select>`,
      })}
      ${switchRow(
        "悬停即钉住",
        "开启后，悬停打开的窗口默认处于钉住状态，不会因为指针移开而关闭；仍可用图钉取消",
        "hoverPinByDefault",
      )}
      ${switchRow(
        "打开后自动聚焦",
        "适合键盘操作：窗口一出现焦点就在编辑器里，可以直接打字；代价是主编辑器的光标会被抢走",
        "hoverAutoFocus",
      )}
      ${settingRow({
        title: "关闭延迟",
        inline: true,
        tip: ["指针离开未钉住窗口后，等待多久关闭，单位 ms，范围 100~1500", "延迟太短容易来不及把鼠标移进窗口；太长会挡住视线"],
        control: `<input
        class="obplugin-input"
        type="number"
        min="100"
        max="1500"
        step="50"
        x-model="hoverCloseDelay"
        x-on:change="persistHoverEditor"
      />`,
      })}
      ${settingRow({
        title: "最多窗口",
        inline: true,
        tip: ["同时存在的悬浮窗上限，范围 1~6", "超出时优先关掉最早打开、且未钉住的窗口"],
        control: `<input
        class="obplugin-input"
        type="number"
        min="1"
        max="6"
        step="1"
        x-model="hoverMaxWindows"
        x-on:change="persistHoverEditor"
      />`,
      })}
    </div>
  </div>`;
}
