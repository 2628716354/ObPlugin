/**
 * 「悬浮大纲」设置卡片：位置、宽度、字号、显示级别与阅读体验开关。
 *
 * 卡片只改外观；固定 / 显隐 / 左右切换 / 折叠 / 搜索都在命令面板里，不重复放入口。
 */
import { featureCardHeader } from "../../core/settings/feature-card";
import { settingRow } from "../../core/settings/setting-row";

/** 开关行：标签 + 说明 + 悬浮提示，改动即时保存 */
function switchRow(title: string, tip: string | string[], model: string): string {
  return settingRow({
    title,
    tip,
    inline: true,
    control: `<label class="obplugin-switch">
        <input type="checkbox" x-model="${model}" x-on:change="persistFloatingToc" />
        <span class="obplugin-slider"></span>
      </label>`,
  });
}

export function floatingTocSettingsCard(): string {
  return `
  <div class="obplugin-card">${featureCardHeader({
    featureId: "floating-toc",
    title: "悬浮大纲",
    desc: "贴着笔记边缘的迷你目录，随滚动高亮当前标题",
    help: [
      "每个 Markdown 窗格（含弹窗窗口）各有一份大纲：默认固定成左侧一列目录，正文自动让开；取消固定后收成一列小横线，指针移上去再展开标题文字",
      "面板顶部一排小图标：固定 / 搜索 / 回到顶部 / 跳到末尾 / 复制目录 / 折叠全部，鼠标悬停有提示；固定图标为强调色时表示当前已固定",
      "滚动阅读视图 / 实时预览时自动高亮当前标题，并同时强调它的上级标题；点击标题跳到对应行（源码模式会把光标也移过去）",
      "Ctrl / Cmd + 点击某个标题，折叠或展开它下面的目录；命令面板里还有「折叠 / 展开全部层级」；面板获得焦点后按 ←/→ 也能收起 / 展开当前层级",
      "命令「悬浮大纲：搜索标题」默认快捷键 Alt+F：面板内出现搜索框，空格分隔多个关键词需同时命中，命中的字会高亮，↑/↓ 切换命中项，回车跳转，Esc 关闭（搜索时不会改动笔记）；面板获得焦点时直接打字也会打开搜索框",
      "标题里写了 [[笔记]] 或 [文字](链接) 时，目录里只显示文字：点链接文字打开链接（Ctrl / Cmd + 点击在新标签页打开），点行内其它位置仍然是跳到这个标题",
      "命令「悬浮大纲：显示 / 隐藏当前面板」「固定 / 取消固定」「切换左右位置」都在命令面板里，改完位置会写回设置",
      "标题来自 Obsidian 已解析的元数据，不需要手动维护；只显示到「最多显示到」指定的级别",
    ],
  })}

    <div class="obplugin-divider"></div>
    <div class="obplugin-settings-rows">
      ${settingRow({
        title: "默认位置",
        inline: true,
        tip: ["左 / 右只影响新打开的面板", "命令「切换左右位置」会同步改这里"],
        control: `<select class="dropdown" x-model="floatingTocPosition" x-on:change="persistFloatingToc">
        <option value="left">左侧</option>
        <option value="right">右侧</option>
      </select>`,
      })}
      ${settingRow({
        title: "面板宽度",
        inline: true,
        tip: ["展开后标题区的最大宽度，单位 rem，范围 10~30", "宽度会随标题长度自适应，最长不超过这里的值"],
        control: `<input
        class="obplugin-input"
        style="width: 96px"
        type="number"
        min="10"
        max="30"
        step="1"
        x-model="floatingTocWidth"
        x-on:change="persistFloatingToc"
      />`,
      })}
      ${settingRow({
        title: "标题字号",
        inline: true,
        tip: ["目录文字大小，单位 rem，范围 0.6~1.0", "字号调大会让面板变宽，正文让位也会跟着变"],
        control: `<input
        class="obplugin-input"
        style="width: 96px"
        type="number"
        min="0.6"
        max="1"
        step="0.05"
        x-model="floatingTocFontSize"
        x-on:change="persistFloatingToc"
      />`,
      })}
      ${settingRow({
        title: "最多显示到",
        inline: true,
        tip: ["只把指定级别及以上的标题放进大纲（Obsidian 只支持 H1~H6）", "选择 H1 时只看一级标题，笔记很长时更清爽"],
        control: `<select class="dropdown" x-model="floatingTocMaxLevel" x-on:change="persistFloatingToc">
        <option value="1">H1</option>
        <option value="2">H1 ~ H2</option>
        <option value="3">H1 ~ H3</option>
        <option value="4">H1 ~ H4</option>
        <option value="5">H1 ~ H5</option>
        <option value="6">H1 ~ H6</option>
      </select>`,
      })}
      ${switchRow(
        "启动时固定展开",
        "打开笔记就显示完整标题列表；关掉则平时只显示指示条，指针移上去才展开",
        "floatingTocPinned",
      )}
      ${switchRow(
        "同步高亮上级标题",
        "滚动时除当前标题外，也强调它所在的那一级父标题，便于判断读到哪一章",
        "floatingTocHighlightParent",
      )}
      ${switchRow(
        "按标题样式显示",
        "每一级目录用主题里对应标题的颜色 / 字重 / 字号显示，层级一眼可辨；关闭时统一用正文灰色",
        "floatingTocHeadingStyle",
      )}
      ${switchRow(
        "缩进竖线",
        "子级标题左侧画一条浅色竖线，长目录里更容易看清缩进层级",
        "floatingTocIndentGuides",
      )}
      ${switchRow(
        "显示完整标题",
        "长标题换行显示、不省略；关闭时单行显示，超出部分用省略号省略",
        "floatingTocWrapTitles",
      )}
      ${switchRow(
        "只展开当前标题",
        "只展开当前读到的这一支，其它层级自动收起；滚动时跟随当前标题切换，手动展开的层级会在下次滚动时收回",
        "floatingTocCurrentPathOnly",
      )}
    </div>
  </div>`;
}
