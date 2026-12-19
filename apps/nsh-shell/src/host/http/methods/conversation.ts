// 「conversation」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  ConversationList,
  ConversationRow,
  MessageDto,
  MessagePage,
  MessageSearchHit,
  MessageSearchResult,
} from "../types.ts";
import { HostApiError, badResponse, createTimedSignal, expectArray, finiteNumber, isRecord, timeoutLabel } from "../helpers.ts";

export interface ConversationMethods {
  createConversation(title?: string): Promise<string> ;
  sendMessage(
    conversationId: string,
    text: string,
    idempotencyKey?: string,
  ): Promise<MessageDto> ;
  listMessages(
    conversationId: string,
    afterSeq: number,
    limit?: number,
  ): Promise<MessagePage> ;
  requestAdvice(input: {
    readonly exercises: readonly string[];
    /**
     * 动作名 → 动作库英文 target。
     *
     * 服务端用它定主攻肌群：比从中文名猜准，「器械推肩」这类口语名只能靠它。
     */
    readonly targets?: Readonly<Record<string, string>>;
    readonly history: readonly {
      readonly date: string;
      readonly name: string;
      readonly weight_kg: number | null;
      readonly reps: number | null;
      readonly workout_id: number;
    }[];
  }): Promise<{
    summary?: string;
    per_exercise?: readonly {
      name?: string;
      has_history?: boolean;
      suggested_weight?: number | null;
      suggested_reps?: number | null;
      suggested_sets?: number | null;
      last_weight?: number | null;
      last_reps?: number | null;
      last_date?: string | null;
      /** 近几次训练 e1RM 的加权基线：状态板上的「个人 1RM」 */
      baseline_e1rm?: number | null;
      rationale?: readonly string[];
      /** measured / transferred / first */
      confidence?: string;
      transfer_from?: string | null;
    }[];
    heatmap?: {
      average?: number;
      summary?: string;
      trained?: number;
      total?: number;
      groups?: readonly {
        key?: string;
        label?: string;
        score?: number;
        level?: number;
        band?: string;
        sets?: number;
        /** 该组本周目标区间的下限 / 最佳 / 上限（MEV / MAV / MRV） */
        mev?: number | null;
        mav?: number | null;
        mrv?: number | null;
      }[];
    };
  }>;
  searchMessages(
    query: string,
    options?: { conversationId?: string; limit?: number },
  ): Promise<MessageSearchResult> ;
  listConversations(limit?: number): Promise<ConversationList> ;
  pollMessages(
    conversationId: string,
    fromSeq: number,
    onPage: (page: MessagePage) => void,
    onError?: (error: unknown) => void,
  ): () => void ;
}

export const conversationMethods = {
  async createConversation(this: HttpHostApi, title?: string): Promise<string> {
    const body = title === undefined ? {} : { title };
    const result = await this.request<{ conversation_id: string }>(
      "POST",
      "/v1/conversations",
      body,
    );
    return result.conversation_id;
  },

  async sendMessage(this: HttpHostApi, 
    conversationId: string,
    text: string,
    idempotencyKey?: string,
  ): Promise<MessageDto> {
    const extra: Record<string, string> = {};
    if (idempotencyKey) {
      extra["idempotency-key"] = idempotencyKey;
    }
    return this.request<MessageDto>(
      "POST",
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages`,
      { text, role: "user" },
      extra,
    );
  },

  async listMessages(this: HttpHostApi, 
    conversationId: string,
    afterSeq: number,
    limit = 200,
  ): Promise<MessagePage> {
    const path =
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages` +
      `?after_seq=${Math.max(0, Math.floor(afterSeq))}&limit=${Math.max(1, Math.floor(limit))}`;
    const raw: unknown = await this.request<MessagePage>("GET", path);
    const body = isRecord(raw) ? raw : {};
    const messages: MessageDto[] = expectArray(raw, "messages", path)
      .filter(isRecord)
      .filter((message) => typeof message.message_id === "string")
      .map((message) => ({
        ...(message as unknown as MessageDto),
        text: typeof message.text === "string" ? message.text : "",
        role:
          message.role === "assistant" || message.role === "system"
            ? message.role
            : "user",
      }));
    return {
      ...(body as unknown as MessagePage),
      messages,
      cursor: finiteNumber(body.cursor, 0),
      has_more: body.has_more === true,
    };
  },

  async requestAdvice(this: HttpHostApi, input: {
    readonly exercises: readonly string[];
    /**
     * 动作名 → 动作库英文 target。
     *
     * 服务端用它定主攻肌群：比从中文名猜准，「器械推肩」这类口语名只能靠它。
     */
    readonly targets?: Readonly<Record<string, string>>;
    readonly history: readonly {
      readonly date: string;
      readonly name: string;
      readonly weight_kg: number | null;
      readonly reps: number | null;
      readonly workout_id: number;
    }[];
  }): Promise<{
    summary?: string;
    per_exercise?: readonly {
      name?: string;
      has_history?: boolean;
      suggested_weight?: number | null;
      suggested_reps?: number | null;
      suggested_sets?: number | null;
      last_weight?: number | null;
      last_reps?: number | null;
      last_date?: string | null;
      /** 近几次训练 e1RM 的加权基线：状态板上的「个人 1RM」 */
      baseline_e1rm?: number | null;
      rationale?: readonly string[];
      /** measured / transferred / first */
      confidence?: string;
      transfer_from?: string | null;
    }[];
    heatmap?: {
      average?: number;
      summary?: string;
      trained?: number;
      total?: number;
      groups?: readonly {
        key?: string;
        label?: string;
        score?: number;
        level?: number;
        band?: string;
        sets?: number;
        /** 该组本周目标区间的下限 / 最佳 / 上限（MEV / MAV / MRV） */
        mev?: number | null;
        mav?: number | null;
        mrv?: number | null;
      }[];
    };
  }> {
    const timed = createTimedSignal(this.requestTimeoutMs);
    try {
      let response: Response;
      let text: string;
      try {
        response = await fetch(`${this.baseUrl}/v1/training/advice`, {
          method: "POST",
          headers: { ...this.headers, "content-type": "application/json" },
          body: JSON.stringify(input),
          signal: timed.signal,
        });
        text = await response.text();
      } catch (cause) {
        if (timed.timedOut()) {
          throw new HostApiError(
            "NETWORK",
            0,
            `请求超时（${timeoutLabel(this.requestTimeoutMs)}）：POST /v1/training/advice`,
          );
        }
        throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
      }
      if (!response.ok) {
        throw new HostApiError("ADVICE_FAILED", response.status, text);
      }
      try {
        return JSON.parse(text) as never;
      } catch {
        throw badResponse("/v1/training/advice", "返回了非 JSON 响应");
      }
    } finally {
      timed.clear();
    }
  },

  async searchMessages(this: HttpHostApi, 
    query: string,
    options: { conversationId?: string; limit?: number } = {},
  ): Promise<MessageSearchResult> {
    const params = new URLSearchParams({ q: query });
    if (options.conversationId) params.set("conversation_id", options.conversationId);
    if (options.limit) params.set("limit", String(options.limit));
    const path = `/v1/messages/search?${params.toString()}`;
    const raw: unknown = await this.request<MessageSearchResult>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as MessageSearchResult),
      hits: expectArray(raw, "hits", path).filter(
        (entry): entry is MessageSearchHit =>
          isRecord(entry) &&
          typeof entry.message_id === "string" &&
          typeof entry.snippet === "string",
      ),
      scanned_conversations: finiteNumber(body.scanned_conversations, 0),
      truncated: body.truncated === true,
    };
  },

  async listConversations(this: HttpHostApi, limit = 200): Promise<ConversationList> {
    const path = `/v1/conversations?limit=${Math.max(1, Math.floor(limit))}`;
    const raw: unknown = await this.request<ConversationList>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as ConversationList),
      conversations: expectArray(raw, "conversations", path).filter(
        (row): row is ConversationRow =>
          isRecord(row) && typeof row.conversation_id === "string",
      ),
      has_more: body.has_more === true,
    };
  },

  pollMessages(this: HttpHostApi, 
    conversationId: string,
    fromSeq: number,
    onPage: (page: MessagePage) => void,
    onError?: (error: unknown) => void,
  ): () => void {
    let cursor = fromSeq;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const tick = async () => {
      if (stopped || inFlight) {
        return;
      }
      inFlight = true;
      try {
        const page = await this.listMessages(conversationId, cursor);
        if (stopped) {
          return;
        }
        cursor = page.cursor;
        if (page.messages.length > 0) {
          onPage(page);
        }
      } catch (error) {
        if (!stopped && onError) {
          onError(error);
        }
      } finally {
        inFlight = false;
        if (!stopped) {
          timer = setTimeout(tick, this.pollIntervalMs);
        }
      }
    };

    timer = setTimeout(tick, this.pollIntervalMs);

    return () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }
};
