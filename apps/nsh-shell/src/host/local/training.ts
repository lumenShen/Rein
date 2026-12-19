// 本机训练计算引擎（入口壳）。
//
// 实现在 ./training/：
// - `data.ts`：肌束/评估组/装备别名等静态表与全部类型
// - `activationRules.ts`：动作名 → 肌束激活映射（578 行数据表，顺序即优先级）
// - `engine.ts`：激活解析、日期工具、e1RM、热力图
// - `advice.ts`：重量建议与单次训练三重得分
//
// 算法与 `crates/training-score`、`apps/server/src/routes_advice.rs` 及
// `routes_agenda.rs::score_view` 逐条对齐。
//
// 边界：纯函数，不碰存储、网络与 NSH 运行时，供 `LocalHostApi`、
// `local/model.ts` 与 `node --test` 共用。
//
// 不要往这个文件里加实现。

export * from "./training/data.ts";
export * from "./training/activationRules.ts";
export * from "./training/engine.ts";
export * from "./training/advice.ts";
