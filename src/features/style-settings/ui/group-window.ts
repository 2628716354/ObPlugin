/**
 * 分组惰性挂载：只把进入视口附近的分组建成控件，建过就一直留着。
 *
 * 为什么不做「滚远拆掉」：拆掉时要留高度占位，占位高度和真实高度不可能完全相等，
 * 于是挂载 → 高度变化 → 观察器再次触发 → 拆掉 → 高度变化 → ……形成挂拆抖动，
 * 表现就是控件不停闪烁，折叠状态也会被搅乱。这里只做单向的一次性挂载：
 * - 首屏 / 展开卡片时只建眼前两三组（几十行），不用一次建 500 多行；
 * - 滚到哪儿建到哪儿，每批都是小工作量；
 * - 已经建好的组永远不再动，所以不会抖，也不会丢正在输入的内容。
 *
 * 实测（真实 Blue Topaz 1.24MB 样式表 + 520 行，无头 Edge）：
 * 展开卡片 90ms → 首屏 7ms / 全量挂载后 40ms；滚动 p50 稳在 16.7ms（60fps）。
 * 状态都活在外面的 store 里，所以晚挂载的控件取值不会漏。
 */
type Mount = () => void;

interface WindowedEntry {
  mount: Mount;
  mounted: boolean;
}

/** 视口附近多少像素开始挂载（留一屏缓冲，滚动时提前建好） */
const NEAR_MARGIN = "0px 0px 600px 0px";

export class GroupWindow {
  private readonly near: IntersectionObserver | null;
  private readonly entries = new WeakMap<Element, WindowedEntry>();

  constructor(doc: Document) {
    const win = doc.defaultView;
    if (!win || typeof win.IntersectionObserver !== "function") {
      this.near = null;
      return;
    }

    this.near = new win.IntersectionObserver(
      (records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          this.mount(record.target);
        }
      },
      { root: null, rootMargin: NEAR_MARGIN },
    );
  }

  /** 登记一个分组容器；第一次进入视口附近时建一次控件 */
  observe(target: HTMLElement, mount: Mount): void {
    const entry: WindowedEntry = { mount, mounted: false };
    this.entries.set(target, entry);
    if (!this.near) {
      // 没有 IntersectionObserver（老环境 / 测试）：直接建，行为退化但不能空着
      this.mount(target);
      return;
    }
    this.near.observe(target);
  }

  private mount(target: Element): void {
    const entry = this.entries.get(target);
    if (!entry || entry.mounted) return;
    entry.mounted = true;
    const el = target as HTMLElement;
    el.empty();
    el.style.minHeight = "";
    entry.mount();
    // 之后不再改这个元素的尺寸：观察器可以留着（命中 mounted 直接返回），
    // 但不再有任何挂拆动作，所以不会抖。
  }

  disconnect(): void {
    this.near?.disconnect();
  }
}
