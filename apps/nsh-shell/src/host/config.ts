// 宿主连接的默认配置。
//
// 为什么允许注入：同一个壳要能跑在开发机（连 127.0.0.1）、测试环境（无网络，直接回退
// 演示数据）和真实部署（由 embedding 传入地址与票据）里。把地址写死在源码里会让
// 打包出来的客户端永远连开发机。
//
// 约定：embedding 在启动前设置 `globalThis.__REIN_HOST__`；没有时回退到开发默认值。

import { HttpHostApi } from "./http";
import type { HostApiConfig } from "./http";

/** 开发默认地址：`rein-server` 的默认监听端口。 */
const DEV_BASE_URL = "http://127.0.0.1:8080";

/**
 * 开发默认账号。
 *
 * 这是 `insecure-dev` 模式下的**演示身份**，写在这里的唯一理由是让 `nsh run` 起来就能
 * 看到数据。真实部署必须通过 `__REIN_HOST__` 传入票据或真实账号——服务端在
 * `production` 下会拒绝 `insecure-dev`，所以这个默认值不可能被误用到生产。
 */
const DEV_ACCOUNT = "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813";
/**
 * 开发默认设备。
 *
 * WS 的 `hello` 帧必须带设备 ID：`insecure-dev` 下服务端用它给会话归因（不落库、不校验）；
 * ticket 模式下它必须与票据里的设备一致，所以真实部署由 `__REIN_HOST__` 传入。
 * 这里固定一个值而不是每次随机生成：随机设备 ID 会让服务端日志里的"设备"每次启动都变，
 * 排障时无法把两次会话对上。
 */
const DEV_DEVICE = "dev_01a25fe3-aee5-75d9-b28d-8231cd6bd813";

interface HostGlobal {
  __REIN_HOST__?: HostApiConfig;
}

/**
 * 解析生效的宿主配置。
 *
 * WS 建连与 HTTP 请求必须用**同一份**配置：账号、票据、设备三者只要有一处不一致，
 * 服务端就会把同一次操作看成两个身份。
 */
export function resolveHostConfig(): HostApiConfig {
  const injected = (globalThis as unknown as HostGlobal).__REIN_HOST__;
  if (injected) return injected;
  return {
    baseUrl: DEV_BASE_URL,
    accountId: DEV_ACCOUNT,
    deviceId: DEV_DEVICE,
  };
}

/**
 * 构造宿主客户端。
 *
 * 配置非法时返回 `null` 而不是抛：壳在拿不到宿主时必须仍然可渲染，
 * 否则一个配置错误会让整个应用白屏。
 */
export function createHostApi(): HttpHostApi | null {
  try {
    return new HttpHostApi(resolveHostConfig());
  } catch {
    return null;
  }
}
