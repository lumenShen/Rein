// NSH 绑定待 M0 验证后接入。
// 本文件只声明 JSX 节点槽位类型：不 import 任何 NSH 模块。

/**
 * NSH 的 JSX 节点类型尚未锁定。M0 验证后必须替换为框架真实类型；
 * 在此之前该槽位只用于布局占位，不得参与业务判断。
 */
export type SlotNode = any;
