// DTO 类型的聚合入口。
//
// 实现在 `./types/`（ai / agenda / timer / run / server / plugins 六个域）。
//
// 为什么用 `.ts` 扩展名：项目的测试直接用 `node --test` 加载 `.ts` 源文件，
// Node 26 的类型剥离**不做扩展名推断**（`Cannot find module './http/types'`），
// 所以内部相对引用必须写全。`./types` 这个路径还会与 `./types/` 目录冲突。
//
// 不要往这个文件里加实现。

export * from "./types/ai.ts";
export * from "./types/agenda.ts";
export * from "./types/timer.ts";
export * from "./types/run.ts";
export * from "./types/server.ts";
export * from "./types/plugins.ts";
