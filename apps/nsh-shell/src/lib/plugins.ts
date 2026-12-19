// 插件管理纯逻辑层（对外入口，2 行壳）。
//
// 实现已按职责拆到 `./plugins/` 下的 7 个模块（types / templates / constants /
// visibility / view / parse / local / catalog）。这里只做转出，理由有两个：
//
// 1. 外部 `from "../lib/plugins"` 的写法完全不变（App.tsx、demo、host 都在用）；
// 2. `node --test` 的 ESM loader 不会把 `../lib/plugins` 解析到目录索引，
//    保留这个同名文件比给每个测试补 `/index.ts` 更稳妥。
//
// 不要往这个文件里加任何实现。

export * from "./plugins/index";
