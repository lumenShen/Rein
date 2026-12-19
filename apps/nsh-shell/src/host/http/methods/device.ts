// 「device」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  DeviceDto,
  DeviceList,
  DeviceRevokeResult,
} from "../types.ts";
import { HostApiError, createTimedSignal, expectArray, isRecord, timeoutLabel, toError } from "../helpers.ts";

export interface DeviceMethods {
  listDevices(): Promise<DeviceList> ;
  revokeDevice(deviceId: string): Promise<DeviceRevokeResult> ;
  deleteAccount(): Promise<{ deleted: boolean; events: number; conversations: number }> ;
  exportAccount(): Promise<string> ;
  listActiveSessions(): Promise<{
    server_now_ms: number;
    sessions: import("../../../lib/remoteSessions").ActiveSessionDto[];
  }>;
  heartbeatActiveSession(
    sessionId: string,
    payload: {
      device_id: string;
      role: "owner" | "viewer";
      kind?: string;
      title?: string;
      lease_epoch?: number;
      ttl_ms?: number;
    },
  ): Promise<{
    server_now_ms: number;
    session: import("../../../lib/remoteSessions").ActiveSessionDto;
  }>;
  stopActiveSession(
    sessionId: string,
    payload: {
      device_id: string;
      expected_epoch?: number;
      reason?: string;
    },
  ): Promise<{
    ok: boolean;
    session_id: string;
    already_stopped: boolean;
    lease_epoch: number;
    server_now_ms: number;
  }>;
}

export const deviceMethods = {
  async listDevices(this: HttpHostApi): Promise<DeviceList> {
    const path = "/v1/devices";
    const raw: unknown = await this.request<DeviceList>("GET", path);
    return {
      devices: expectArray(raw, "devices", path).filter(
        (entry): entry is DeviceDto => isRecord(entry) && typeof entry.device_id === "string",
      ),
    };
  },

  async revokeDevice(this: HttpHostApi, deviceId: string): Promise<DeviceRevokeResult> {
    return this.request<DeviceRevokeResult>(
      "POST",
      `/v1/devices/${encodeURIComponent(deviceId)}/revoke`,
      {},
    );
  },

  async deleteAccount(this: HttpHostApi): Promise<{ deleted: boolean; events: number; conversations: number }> {
    const account = this.accountId;
    if (!account) {
      throw new HostApiError("BAD_REQUEST", 0, "当前连接没有账号 id，无法删除");
    }
    return this.request<{ deleted: boolean; events: number; conversations: number }>(
      "DELETE",
      `/v1/account?confirm=${encodeURIComponent(account)}`,
    );
  },

  async exportAccount(this: HttpHostApi): Promise<string> {
    const separator = this.query.length === 0 ? "" : `?${this.query.slice(1)}`;
    const url = `${this.baseUrl}/v1/export${separator}`;
    const timed = createTimedSignal(this.requestTimeoutMs);
    try {
      let response: Response;
      let text: string;
      try {
        response = await fetch(url, { method: "GET", headers: this.headers, signal: timed.signal });
        text = await response.text();
      } catch (cause) {
        if (timed.timedOut()) {
          throw new HostApiError(
            "NETWORK",
            0,
            `请求超时（${timeoutLabel(this.requestTimeoutMs)}）：GET /v1/export`,
          );
        }
        throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
      }
      if (!response.ok) {
        throw toError(response.status, text);
      }
      return text;
    } finally {
      timed.clear();
    }
  },

  async listActiveSessions(this: HttpHostApi): Promise<{
    server_now_ms: number;
    sessions: import("../../../lib/remoteSessions").ActiveSessionDto[];
  }> {
    return this.request("GET", "/v1/active-sessions");
  },

  async heartbeatActiveSession(this: HttpHostApi, 
    sessionId: string,
    payload: {
      device_id: string;
      role: "owner" | "viewer";
      kind?: string;
      title?: string;
      lease_epoch?: number;
      ttl_ms?: number;
    },
  ): Promise<{
    server_now_ms: number;
    session: import("../../../lib/remoteSessions").ActiveSessionDto;
  }> {
    return this.request(
      "POST",
      `/v1/active-sessions/${encodeURIComponent(sessionId)}/heartbeat`,
      payload,
    );
  },

  async stopActiveSession(this: HttpHostApi, 
    sessionId: string,
    payload: {
      device_id: string;
      expected_epoch?: number;
      reason?: string;
    },
  ): Promise<{
    ok: boolean;
    session_id: string;
    already_stopped: boolean;
    lease_epoch: number;
    server_now_ms: number;
  }> {
    return this.request(
      "POST",
      `/v1/active-sessions/${encodeURIComponent(sessionId)}/stop`,
      payload,
    );
  }
};
