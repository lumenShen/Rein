// Host API 传输层的构造期验收。
//
// 只测「不依赖网络」的部分：配置校验与错误映射。真正的 HTTP 行为由服务端集成测试
// 与人工联调覆盖——在测试里假装一个 fetch 只会测到假货。

import { expect, test } from "nsh/test";

import { HostApiError, HttpHostApi } from "../src/host/http";

test("缺少 ticket 与 accountId 时拒绝构造", () => {
  let caught: unknown;
  try {
    new HttpHostApi({ baseUrl: "http://127.0.0.1:8080" });
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof HostApiError).toBe(true);
  expect((caught as HostApiError).code).toBe("CONFIG_INVALID");
});

test("baseUrl 不是 http(s) 时拒绝构造", () => {
  let caught: unknown;
  try {
    new HttpHostApi({ baseUrl: "ws://127.0.0.1:8080", accountId: "acc_1" });
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof HostApiError).toBe(true);
  expect((caught as HostApiError).code).toBe("CONFIG_INVALID");
});

test("insecure-dev 与 ticket 两种配置都能构造", () => {
  // 构造成功即可：真正的请求会在没有服务端时以 NETWORK 失败，
  // 那是运行时行为，不适合在这里断言。
  const insecure = new HttpHostApi({ baseUrl: "http://127.0.0.1:8080/", accountId: "acc_1" });
  expect(insecure).toBeTruthy();
  const ticketed = new HttpHostApi({ baseUrl: "http://127.0.0.1:8080", ticket: "abc" });
  expect(ticketed).toBeTruthy();
});
