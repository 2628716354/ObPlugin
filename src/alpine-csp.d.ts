/**
 * Alpine.js CSP 构建没有自带类型声明，这里给出用到的最小接口。
 */
declare module "@alpinejs/csp" {
  interface AlpineInstance {
    /** 注册 x-data 组件工厂 */
    data(name: string, factory: () => object): void;
    /** 初始化指定 DOM 树上的 Alpine 指令 */
    initTree(element: HTMLElement): void;
    /** 销毁指定 DOM 树上的 Alpine 状态与副作用 */
    destroyTree(element: HTMLElement): void;
    /** 读取元素所在 x-data 作用域的响应式数据代理 */
    $data(element: Element): Record<string, unknown>;
  }

  const Alpine: AlpineInstance;
  export default Alpine;
}
