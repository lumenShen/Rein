// 课表模块对外统一出口。
//
// 导入本文件会自动注册所有内置高校教务适配器（含桂林电子科技大学 EAMS5 与广西科技大学正方 zftal）。

import "./adapters/supwisdom";
import "./adapters/zfsoft";

export * from "./types";
export * from "./dates";
export * from "./rsa";
export * from "./httpSession";
export * from "./adapter";
export * from "./adapters/supwisdom";
export * from "./adapters/zfsoft";
export * from "./store";
export * from "./projection";
