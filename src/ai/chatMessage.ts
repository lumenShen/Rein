import type {
  AiChatMessage,
  AiDocMeta,
  AiMessage,
  KbEntry,
  ProcessSegment,
  ProcessToolCall,
  ToolCallRecord,
} from '@/types'

/** 旧版持久化记录 → 过程段工具调用（历史恢复用，保留放大镜元数据） */
export function legacyCallToProcess(t: ToolCallRecord, i: number, msgId: string): ProcessToolCall {
  return {
    callId: t.zoomId ?? `tc-${msgId}-${i}`,
    toolName: t.label || t.name,
    rawName: t.name,
    arguments: t.argsBrief,
    result: t.resultBrief,
    isError: t.status === 'error',
    pending: false,
    ...(t.resultImage ? { resultImage: t.resultImage } : {}),
    ...(t.zoomId
      ? { zoomId: t.zoomId, zoomW: t.zoomW, zoomH: t.zoomH, ...(t.zoomRect ? { zoomRect: t.zoomRect } : {}) }
      : {}),
  }
}

/**
 * 持久化聊天消息 → 前端消息。
 *
 * 冷启动全量加载与分页加载必须走同一个入口，否则 seq/anchorId、旧版过程段和
 * payload 字段的恢复口径会漂移。损坏的 payload 只忽略结构化部分，文本仍可读。
 */
export function fromStoredChatMessage(s: AiChatMessage): AiMessage {
  const m: AiMessage = {
    id: s.id,
    role: s.role,
    kind: s.kind,
    at: s.createdAt,
    seq: s.seq,
    anchorId: s.anchorId ?? undefined,
  }
  if (s.text) m.text = s.text
  if (s.imageBase64) {
    m.imageBase64 = s.imageBase64
    m.mime = s.mime ?? 'image/jpeg'
  }
  if (s.payload) {
    try {
      const p = JSON.parse(s.payload) as {
        items?: AiMessage['items']
        source?: AiMessage['source']
        committedAt?: string | null
        mealType?: AiMessage['mealType']
        proposal?: AiMessage['proposal']
        thinking?: string
        thinkingSec?: number
        segments?: ProcessSegment[]
        quote?: string
        calls?: ToolCallRecord[]
        doc?: AiDocMeta
        images?: AiMessage['images']
        imgNote?: string
        voice?: AiMessage['voiceMeta']
        files?: KbEntry[]
      }
      if (s.kind === 'food-parse') {
        m.items = p.items
        m.source = p.source
        if (p.committedAt) m.committed = true
        if (p.mealType) m.mealType = p.mealType
        if (p.proposal) m.proposal = p.proposal
        if (p.thinking) m.thinking = p.thinking
      } else if (p.thinking) {
        m.thinking = p.thinking
      }
      if (s.kind === 'tools' && p.calls) m.toolCalls = p.calls
      if (p.segments?.length) m.segments = p.segments
      if (typeof p.thinkingSec === 'number') m.thinkingSec = p.thinkingSec
      if (p.quote) m.quoteText = p.quote
      if (p.doc) m.doc = p.doc
      if (p.images) m.images = p.images
      if (p.imgNote) m.imgNote = p.imgNote
      if (p.voice) m.voiceMeta = p.voice
      if (p.files?.length) m.files = p.files
    } catch {
      /* 损坏的历史 payload 忽略，卡片仍可展示文本 */
    }
  }
  if (!m.segments?.length) {
    const segs: ProcessSegment[] = []
    if (m.thinking) segs.push({ kind: 'reasoning', text: m.thinking })
    for (const [i, t] of (m.toolCalls ?? []).entries()) {
      segs.push({ kind: 'tool', call: legacyCallToProcess(t, i, m.id) })
    }
    if (segs.length > 0) m.segments = segs
  }
  return m
}
