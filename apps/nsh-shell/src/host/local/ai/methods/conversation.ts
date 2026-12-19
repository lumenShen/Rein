// 「conversation」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，方法体未改动；
// 首参补 `this: LocalAiEngine` 是因为对象字面量的方法默认没有 this 类型。

import type { LocalAiEngine } from "../../ai.ts";
import type { ConversationList, MessagePage, MessageSearchResult } from "../../../http.ts";
import type { LocalMessage } from "../../store.ts";
import { searchLocalMessages } from "../search.ts";
import { uuid } from "../../model.ts";
import { toMessageDto } from "../shared.ts";

export interface ConversationMethods {
  listConversations(limit?: number): Promise<ConversationList> ;
  createConversation(title?: string): Promise<string> ;
  listMessages(conversationId: string, afterSeq: number, limit?: number): Promise<MessagePage> ;
  searchMessages(
    query: string,
    options?: { conversationId?: string; limit?: number },
  ): Promise<MessageSearchResult> ;
}

export const conversationMethods = {
  async listConversations(this: LocalAiEngine, limit = 200): Promise<ConversationList> {
    const snapshot = await this.store.coreSnapshot();
    const sorted = [...snapshot.conversations].sort((a, b) => b.updated_at - a.updated_at);
    const max = Math.max(1, Math.trunc(limit));
    const slice = sorted.slice(0, max);

    const latestByConv = new Map<string, LocalMessage>();
    for (const msg of snapshot.messages) {
      const prev = latestByConv.get(msg.conversation_id);
      if (!prev || msg.seq > prev.seq) latestByConv.set(msg.conversation_id, msg);
    }

    return {
      conversations: slice.map((c) => {
        const last = latestByConv.get(c.conversation_id);
        return {
          conversation_id: c.conversation_id,
          title: c.title,
          created_at: c.created_at,
          updated_at: c.updated_at,
          last_message_preview: last ? last.text.slice(0, 60) : undefined,
        };
      }),
      has_more: sorted.length > max,
    };
  },

  async createConversation(this: LocalAiEngine, title?: string): Promise<string> {
    const now = this.nowMs();
    const conversationId = `conv_${uuid()}`;
    const trimmed = title?.trim() || null;
    await this.store.mutate((draft) => ({
      ...draft,
      conversations: [
        ...draft.conversations,
        {
          conversation_id: conversationId,
          title: trimmed,
          created_at: now,
          updated_at: now,
          dirty: true,
        },
      ],
      seq: draft.seq + 1,
      updated_at: now,
    }));
    return conversationId;
  },

  async listMessages(this: LocalAiEngine, conversationId: string, afterSeq: number, limit = 200): Promise<MessagePage> {
    const snapshot = await this.store.coreSnapshot();
    const all = snapshot.messages
      .filter((m) => m.conversation_id === conversationId && m.seq > afterSeq)
      .sort((a, b) => a.seq - b.seq);
    const max = Math.max(1, Math.trunc(limit));
    const page = all.slice(0, max);
    const cursor =
      page.length > 0
        ? page[page.length - 1].seq
        : snapshot.messages
            .filter((m) => m.conversation_id === conversationId)
            .reduce((hi, m) => Math.max(hi, m.seq), afterSeq);
    return {
      messages: page.map(toMessageDto),
      cursor,
      has_more: all.length > max,
    };
  },

  async searchMessages(this: LocalAiEngine, 
    query: string,
    options: { conversationId?: string; limit?: number } = {},
  ): Promise<MessageSearchResult> {
    return searchLocalMessages(await this.store.coreSnapshot(), query, options);
  }
};
