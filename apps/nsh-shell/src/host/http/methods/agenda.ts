// 「agenda」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  AgendaItemDto,
  AgendaItemInput,
  AgendaSnapshot,
  AgendaWriteResult,
  TimerConfigDto,
  TimerPlanDto,
  TimerPlanRoundDto,
  TimerSnapshot,
  TimerWriteResult,
} from "../types.ts";
import { badResponse, expectArray, finiteNumber, isRecord } from "../helpers.ts";

export interface AgendaMethods {
  saveAgendaItem(
    input: AgendaItemInput,
    idempotencyKey?: string,
  ): Promise<AgendaWriteResult> ;
  deleteAgendaItem(itemId: string): Promise<void> ;
  getTimer(): Promise<TimerSnapshot> ;
  getTimerPlan(query: string): Promise<TimerPlanDto> ;
  startTimerPlan(rounds: readonly TimerPlanRoundDto[]): Promise<TimerWriteResult> ;
  startTimerCountUp(): Promise<TimerWriteResult> ;
  sendTimerCommand(
    command: string,
    config?: TimerConfigDto,
    idempotencyKey?: string,
  ): Promise<TimerWriteResult> ;
  listAgenda(from?: number, to?: number, offset?: number, limit?: number): Promise<AgendaSnapshot> ;
}

export const agendaMethods = {
  async saveAgendaItem(this: HttpHostApi, 
    input: AgendaItemInput,
    idempotencyKey?: string,
  ): Promise<AgendaWriteResult> {
    const extra: Record<string, string> = {};
    if (idempotencyKey) {
      extra["idempotency-key"] = idempotencyKey;
    }
    return this.request<AgendaWriteResult>("POST", "/v1/agenda", input, extra);
  },

  async deleteAgendaItem(this: HttpHostApi, itemId: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/agenda/${encodeURIComponent(itemId)}`);
  },

  async getTimer(this: HttpHostApi): Promise<TimerSnapshot> {
    const path = "/v1/timer";
    const raw: unknown = await this.request<TimerSnapshot>("GET", path);
    if (!isRecord(raw) || !isRecord(raw.config)) {
      throw badResponse(path, "缺少 config 对象");
    }
    const config = raw.config;
    for (const key of ["focus_ms", "short_break_ms", "long_break_ms", "cycles_before_long_break"] as const) {
      if (typeof config[key] !== "number" || !Number.isFinite(config[key])) {
        throw badResponse(path, `config.${key} 不是合法数字`);
      }
    }
    if (typeof raw.status !== "string" || typeof raw.mode !== "string") {
      throw badResponse(path, "status / mode 缺失");
    }
    let plan: TimerSnapshot["plan"] = null;
    if (raw.plan !== null && raw.plan !== undefined) {
      if (!isRecord(raw.plan) || !Array.isArray(raw.plan.rounds)) {
        throw badResponse(path, "plan.rounds 不是数组");
      }
      plan = {
        index: finiteNumber(raw.plan.index, 0),
        rounds: raw.plan.rounds
          .filter(isRecord)
          .filter((round) => typeof round.focus_ms === "number" && Number.isFinite(round.focus_ms))
          .map((round) => ({
            focus_ms: round.focus_ms as number,
            break_after_ms:
              typeof round.break_after_ms === "number" && Number.isFinite(round.break_after_ms)
                ? round.break_after_ms
                : null,
            long_break: round.long_break === true,
          })),
      };
    }
    return { ...(raw as unknown as TimerSnapshot), plan };
  },

  async getTimerPlan(this: HttpHostApi, query: string): Promise<TimerPlanDto> {
    const suffix = query.length === 0 ? "" : `?${query}`;
    const path = `/v1/timer/plan${suffix}`;
    const raw: unknown = await this.request<TimerPlanDto>("GET", path);
    if (!isRecord(raw)) {
      throw badResponse(path, "响应不是对象");
    }
    let plan: TimerPlanDto["plan"] = null;
    if (raw.plan !== null && raw.plan !== undefined) {
      if (!isRecord(raw.plan) || !Array.isArray(raw.plan.rounds)) {
        throw badResponse(path, "plan.rounds 不是数组");
      }
      plan = {
        ...(raw.plan as unknown as NonNullable<TimerPlanDto["plan"]>),
        rounds: raw.plan.rounds
          .filter(isRecord)
          .filter((round) => typeof round.focus_ms === "number" && Number.isFinite(round.focus_ms))
          .map((round) => ({
            focus_ms: round.focus_ms as number,
            break_after_ms:
              typeof round.break_after_ms === "number" && Number.isFinite(round.break_after_ms)
                ? round.break_after_ms
                : null,
            long_break: round.long_break === true,
          })),
      };
    }
    return {
      ...(raw as unknown as TimerPlanDto),
      plan,
      covered: Array.isArray(raw.covered) ? (raw.covered as TimerPlanDto["covered"]) : [],
    };
  },

  async startTimerPlan(this: HttpHostApi, rounds: readonly TimerPlanRoundDto[]): Promise<TimerWriteResult> {
    return this.request<TimerWriteResult>("POST", "/v1/timer", {
      command: "start_plan",
      rounds,
    });
  },

  async startTimerCountUp(this: HttpHostApi): Promise<TimerWriteResult> {
    return this.request<TimerWriteResult>("POST", "/v1/timer", { command: "start_count_up" });
  },

  async sendTimerCommand(this: HttpHostApi, 
    command: string,
    config?: TimerConfigDto,
    idempotencyKey?: string,
  ): Promise<TimerWriteResult> {
    const body: { command: string; config?: TimerConfigDto } = { command };
    if (config) {
      body.config = config;
    }
    const extra: Record<string, string> = {};
    if (idempotencyKey) {
      extra["idempotency-key"] = idempotencyKey;
    }
    return this.request<TimerWriteResult>("POST", "/v1/timer", body, extra);
  },

  async listAgenda(this: HttpHostApi, from?: number, to?: number, offset?: number, limit?: number): Promise<AgendaSnapshot> {
    const params: string[] = [];
    if (from !== undefined) {
      params.push(`from=${Math.floor(from)}`);
    }
    if (to !== undefined) {
      params.push(`to=${Math.floor(to)}`);
    }
    // 服务端默认每页 200 条、上限 500。不传 `offset` 就只能拿到第一页——
    // 数据一多，后面的日期在界面上永远看不到（2026-12-11 在真实库里发现）。
    if (offset !== undefined && offset > 0) {
      params.push(`offset=${Math.floor(offset)}`);
    }
    // 调用方明确要更大的页（如启动全量拉取）时传 `limit`：服务端会把超过 500 的
    // 值收敛到上限，这里不额外放大。页数减半 = 往返与快照折叠次数减半。
    if (limit !== undefined && limit > 0) {
      params.push(`limit=${Math.floor(limit)}`);
    }
    const query = params.length > 0 ? `?${params.join("&")}` : "";
    const path = `/v1/agenda${query}`;
    const raw: unknown = await this.request<AgendaSnapshot>("GET", path);
    const body = isRecord(raw) ? raw : {};
    const items: AgendaItemDto[] = expectArray(raw, "items", path)
      .filter(isRecord)
      .filter((item) => typeof item.item_id === "string")
      .map((item) => ({
        ...(item as unknown as AgendaItemDto),
        title: typeof item.title === "string" ? item.title : "",
      }));
    return {
      ...(body as unknown as AgendaSnapshot),
      items,
      cursor: finiteNumber(body.cursor, 0),
      has_more: body.has_more === true,
    };
  }
};
