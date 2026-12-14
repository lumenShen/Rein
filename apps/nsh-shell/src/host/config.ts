// 宿主连接的默认配置。
//
// 为什么允许注入：同一个壳要能跑在开发机（连 127.0.0.1）、测试环境（无网络，直接回退
// 演示数据）和真实部署（由 embedding 传入地址与票据）里。把地址写死在源码里会让
// 打包出来的客户端永远连开发机。
//
// 约定：embedding 在启动前设置 `globalThis.__REIN_HOST__`；没有时回退到开发默认值。

import type { HostApi } from "./api";
import { HttpHostApi } from "./http";
import type { HostApiConfig } from "./http";
import { LocalHostApi } from "./local/host";
import { LocalStore, type StorageLike } from "./local/store";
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

/** 已连上的服务器后端；`null` = 本机模式。 */
let serverBackend: HostApi | null = null;

/** 本机后端与存储（懒建一次：`Storage` 只在第一次读快照时才加载）。 */
let localStore: LocalStore | null = null;
let localBackend: LocalHostApi | null = null;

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
 * 本机存储的实现。
 *
 * 由壳在启动时注入（`installLocalStorage(Storage)`），而不是在这一层 `import { Storage }
 * from "nsh"`：本文件必须能被 Node 单测直接 import（`nsh` 包只在 NSH 运行时里存在）。
 *
 * 没注入时退回内存实现——功能照旧，只是**不跨重启**；诊断接口
 * `hasPersistentLocalStorage()` 让界面能说出这件事，而不是假装写进了磁盘。
 */
let localStorageImpl: StorageLike | null = null;

export function installLocalStorage(storage: StorageLike): void {
  localStorageImpl = storage;
  localStore = null;
  localBackend = null;
}

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    async getItem(key: string) {
      return map.has(key) ? (map.get(key) as string) : null;
    },
    async setItem(key: string, value: string) {
      map.set(key, value);
    },
    async removeItem(key: string) {
      map.delete(key);
    },
  };
}

/**
 * 本机持久化仓库（单例）。
 *
 * 懒建：`Storage` 是异步的，构造不读它；真正取快照时才加载（见 `LocalStore`）。
 */
export function localStoreInstance(): LocalStore {
  if (localStore !== null) return localStore;
  localStore = new LocalStore(localStorageImpl ?? memoryStorage(), () => Date.now());
  return localStore;
}

/** 本机存储是否接上了真正的落盘实现（`false` = 只在内存里，重启即丢）。 */
export function hasPersistentLocalStorage(): boolean {
  return localStorageImpl !== null;
}

/** 本机后端（单例）。 */
export function localHostApi(): LocalHostApi {
  localBackend ??= new LocalHostApi(localStoreInstance(), () => Date.now());
  return localBackend;
}

/**
 * 当前的宿主后端。
 *
 * **永远不返回 `null`**：拿不到服务器时返回本机后端。壳因此不需要在每一处判断
 * 「有没有宿主」——那样每漏一处就是一个功能凭空消失；本机后端让那些功能真的能用。
 * 需要「是否连着服务器」时用 `isServerBackend()`，那是一个明说的状态。
 */
export function createHostApi(): HostApi {
  if (serverBackend !== null) return serverBackend;
  return localHostApi();
}

/**
 * 切换当前后端。
 *
 * `null` = 回到本机模式（连接失败、用户切回本机、账号被删除）。传服务器后端时，调用方
 * 必须**先**完成同步再切换；本机未推送的改动不会因为切换而丢失（它们仍在 `LocalStore` 里，
 * 下次连上继续推）。
 */
export function activateServerHost(api: HostApi | null): void {
  serverBackend = api;
}

/** 当前是否连着服务器（`false` = 本机模式）。 */
export function isServerBackend(): boolean {
  return serverBackend !== null;
}

/** 供「服务器连接」界面使用：按配置构造一个 HTTP 后端，不改变当前生效后端。 */
export function buildHttpHostApi(config: HostApiConfig = resolveHostConfig()): HttpHostApi | null {
  try {
    return new HttpHostApi(config);
  } catch {
    return null;
  }
}
