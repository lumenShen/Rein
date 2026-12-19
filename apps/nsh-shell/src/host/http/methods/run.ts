// 「run」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  RunCreated,
  RunPage,
  RunTrackPointDto,
} from "../types.ts";

export interface RunMethods {
  createRun(conversationId: string, prompt: string): Promise<RunCreated> ;
  getRun(runId: string, afterSeq?: number): Promise<RunPage> ;
  cancelRun(runId: string): Promise<void> ;
  steerRun(runId: string, text: string): Promise<{ queued: number }> ;
  uploadRunTrack(
    trackId: string,
    points: readonly RunTrackPointDto[],
  ): Promise<{ track_id: string; points: number; bytes: number }> ;
  downloadRunTrack(
    trackId: string,
  ): Promise<{ track_id: string; points: RunTrackPointDto[] }> ;
}

export const runMethods = {
  async createRun(this: HttpHostApi, conversationId: string, prompt: string): Promise<RunCreated> {
    return this.request<RunCreated>("POST", "/v1/runs", {
      conversation_id: conversationId,
      prompt,
    });
  },

  async getRun(this: HttpHostApi, runId: string, afterSeq = 0): Promise<RunPage> {
    const path = `/v1/runs/${encodeURIComponent(runId)}?after_seq=${Math.max(0, Math.floor(afterSeq))}`;
    return this.request<RunPage>("GET", path);
  },

  async cancelRun(this: HttpHostApi, runId: string): Promise<void> {
    await this.request<unknown>(
      "POST",
      `/v1/runs/${encodeURIComponent(runId)}/cancel`,
      {},
    );
  },

  async steerRun(this: HttpHostApi, runId: string, text: string): Promise<{ queued: number }> {
    return this.request<{ queued: number }>(
      "POST",
      `/v1/runs/${encodeURIComponent(runId)}/steer`,
      { text },
    );
  },

  async uploadRunTrack(this: HttpHostApi, 
    trackId: string,
    points: readonly RunTrackPointDto[],
  ): Promise<{ track_id: string; points: number; bytes: number }> {
    return this.request(
      "PUT",
      `/v1/run-tracks/${encodeURIComponent(trackId)}`,
      { points },
    );
  },

  async downloadRunTrack(this: HttpHostApi, 
    trackId: string,
  ): Promise<{ track_id: string; points: RunTrackPointDto[] }> {
    return this.request("GET", `/v1/run-tracks/${encodeURIComponent(trackId)}`);
  }
};
