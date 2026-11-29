import type { AiChatMessage, AiMessage } from '@/types'

/** chatPaging 只依赖 ai store 的最小分页接口，不反向 import ai store。 */
export interface PagingAiStore {
  messages: AiMessage[]
  busy: boolean
  chatId: string
  init(): Promise<void>
  mapStored?: (rows: AiChatMessage[]) => AiMessage[]
  replaceMessages?: (next: AiMessage[]) => void
  prependMessages?: (older: AiMessage[]) => void
  appendMessages?: (next: AiMessage[]) => void
}

let current: PagingAiStore | null = null

/** ai store setup 时绑定一次；getter 直接读 ref，分页始终看到实时状态。 */
export function bindPagingAiStore(store: PagingAiStore): void {
  current = store
}

export function pagingAiStore(): PagingAiStore {
  if (!current) throw new Error('chatPaging 尚未绑定 ai store')
  return current
}
