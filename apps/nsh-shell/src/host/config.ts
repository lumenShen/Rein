// 宿主连接的默认配置。
//
// 为什么允许注入：同一个壳要能跑在开发机（连 127.0.0.1）、测试环境（无网络，直接回退
// 演示数据）和真实部署（由 embedding 传入地址与票据）里。把地址写死在源码里会让
// 打包出来的客户端永远连开发机。
//
// 约定：embedding 在启动前设置 `globalThis.__REIN_HOST__`；没有时回退到开发默认值。

import { HttpHostApi } from "./http";
import type { HostApiConfig } from "./http";
import {
  DEFAULT_LOCAL_ACCOUNT_ID,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_LOCAL_DEVICE_ID,
} from "./serverProfiles";

interface HostGlobal {
  __REIN_HOST__?: HostApiConfig;
}

/** 运行时由用户在「我的 / 服务器连接」里切换的生效配置。 */
let runtimeHostConfig: HostApiConfig | null = null;

/**
 * 写入运行时生效的宿主配置（用户切换或保存服务器后立即生效，无需重启）。
 * 若 embedding 注入了 `globalThis.__REIN_HOST__`，仍以注入配置优先。
 */
export function setActiveHostConfig(config: HostApiConfig | null): void {
  runtimeHostConfig = config;
}

/** 当前是否由外部 embedding 强注入了宿主配置。 */
export function hasInjectedHostConfig(): boolean {
  return Boolean((globalThis as unknown as HostGlobal).__REIN_HOST__);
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
  if (runtimeHostConfig) return runtimeHostConfig;
  return {
    baseUrl: DEFAULT_LOCAL_BASE_URL,
    accountId: DEFAULT_LOCAL_ACCOUNT_ID,
    deviceId: DEFAULT_LOCAL_DEVICE_ID,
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
