/**
 * 分组窗口：只把视口附近的分组真正建成控件，滚远了的拆掉（留高度占位）。
 *
 * 为什么要这一层：主题动辄两三百项，一个卡片展开就是 500 多行、上万个节点。
 * 只靠 CSS（`content-visibility`）能少排布一部分，但节点量本身还在，滚动时
 * 每一帧仍要在这几万个节点里做命中测试与样式计算，加上主题 1MB 级样式表就顶不住。
 * 这里把「挂载」变成按视口惰性：展开瞬间只建眼前两三组（几十行），滚过去的组
 * 直接卸掉 —— 无论主题多大，页面里同时存在的控件数是有上限的。
 *
 * 状态都活在外面的 store 里，所以拆掉再建回来是安全的；两类东西要保护：
 * 正在输入的输入框（`document.activeElement`）和正开着的取色面板
 * （`[data-picker-open]`），它们所在的组不拆。
 */
type Mount = () => void;

interface WindowedEntry {
  mount: Mount;
  mounted: boolean;
  /** 拆掉时留的高度占位，避免 scrollHeight 变化导致滚动条跳动 */
  height: number;
}

/** 视口附近多少像素内挂载 */
const NEAR_MARGIN = "0px 0px 600px 0px";
/** 滚出多远之后拆掉（比 NEAR 大，形成滞回区，避免边界反复挂拆） */
const FAR_MARGIN = "1200px 0px 1800px 0px";

export class GroupWindow {
  private readonly near: IntersectionObserver | null;
  private readonly far: IntersectionObserver | null;
  private readonly entries = new WeakMap<Element, WindowedEntry>();

  constructor(doc: Document) {
    const win = doc.defaultView;
    if (!win || typeof win.IntersectionObserver !== "function") {
      this.near = null;
      this.far = null;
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

    this.far = new win.IntersectionObserver(
      (records) => {
        for (const record of records) {
          if (record.isIntersecting) continue;
          this.unmount(record.target);
        }
      },
      { root: null, rootMargin: FAR_MARGIN },
    );
  }

  /** 登记一个分组容器；可见性变化时自动挂 / 拆 */
  observe(target: HTMLElement, mount: Mount): void {
    const entry: WindowedEntry = { mount, mounted: false, height: 0 };
    this.entries.set(target, entry);
    if (!this.near || !this.far) {
      // 没有 IntersectionObserver（老环境 / 测试）：直接建，行为退化但不能空着
      this.mount(target);
      return;
    }
    this.near.observe(target);
    this.far.observe(target);
  }

  private mount(target: Element): void {
    const entry = this.entries.get(target);
    if (!entry || entry.mounted) return;
    entry.mounted = true;
    const el = target as HTMLElement;
    el.empty();
    el.style.minHeight = "";
    entry.mount();
  }

  private unmount(target: Element): void {
    const entry = this.entries.get(target);
    if (!entry || !entry.mounted) return;
    const el = target as HTMLElement;
    // 正在输入 / 正在取色：拆了会丢焦点和未提交的内容，跳过
    if (el.contains(el.ownerDocument.activeElement)) return;
    if (el.querySelector("[data-picker-open]")) return;
    entry.height = el.offsetHeight || entry.height;
    entry.mounted = false;
    el.empty();
    if (entry.height) el.style.minHeight = `${Math.round(entry.height)}px`;
  }

  disconnect(): void {
    this.near?.disconnect();
    this.far?.disconnect();
  }
}
