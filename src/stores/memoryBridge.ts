import type { AiMessage } from '@/types'

/** memory store 只读取 ai 的最小上下文，不反向 import ai store。 */
export interface AiMemoryContext {
  chatId: string
  messages: AiMessage[]
  busy: boolean
}

let current: () => AiMemoryContext = () => ({ chatId: '', messages: [], busy: false })

export function bindAiMemoryContext(get: () => AiMemoryContext): void {
  current = get
}

export function aiMemoryContext(): AiMemoryContext {
  return current()
}
