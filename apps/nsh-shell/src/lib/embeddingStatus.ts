// 记忆向量模型状态的纯展示推导（对齐 AI-Bulter `memory_embedding_sheets.tsx` 的徽章与进度文案）。

import type { MemoryEmbeddingStatusView } from "../host/http";

export type EmbeddingBadgeTone = "success" | "accent" | "danger" | "neutral";

export interface EmbeddingBadge {
  readonly label: string;
  readonly tone: EmbeddingBadgeTone;
}

/** 下载/加载进度百分比：优先服务端 overall_percent，其次按字节/文件回退。 */
export function embeddingProgressPercent(status: MemoryEmbeddingStatusView | undefined): number {
  if (!status) return 0;
  if (typeof status.overall_percent === "number" && Number.isFinite(status.overall_percent)) {
    return Math.max(0, Math.min(100, Math.round(status.overall_percent)));
  }
  if (status.total_bytes > 0) {
    return Math.max(0, Math.min(100, Math.round((status.downloaded_bytes / status.total_bytes) * 100)));
  }
  if (status.files_total > 0) {
    return Math.max(0, Math.min(100, Math.round((status.files_done / status.files_total) * 100)));
  }
  return 0;
}

export function describeLocalEmbeddingBadge(
  status: MemoryEmbeddingStatusView | undefined,
): EmbeddingBadge {
  if (!status) return { label: "读取中", tone: "neutral" };
  const localState = status.local_state ?? status.state;
  if (localState === "ready") return { label: "已就绪", tone: "success" };
  if (localState === "loading") {
    return status.phase === "downloading"
      ? { label: `下载中 ${embeddingProgressPercent(status)}%`, tone: "accent" }
      : { label: "加载中…", tone: "accent" };
  }
  if (localState === "failed") return { label: "加载失败", tone: "danger" };
  if (status.cache_ready) return { label: "已缓存", tone: "neutral" };
  return { label: "未下载", tone: "neutral" };
}

export function describeEmbeddingProgress(status: MemoryEmbeddingStatusView): string | null {
  if (status.phase !== "downloading") return null;
  if (status.current_file) return `正在下载 ${status.current_file}`;
  if (status.files_total > 0) return `已下载 ${status.files_done}/${status.files_total} 个文件`;
  return null;
}

export function isLikelyEmbeddingModel(modelId: string): boolean {
  return /embed|bge|e5|gte|jina|m3e|nomic|snowflake|voyage|text-embedding/i.test(modelId);
}
