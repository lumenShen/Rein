// 会话分支树纯函数（1:1 复刻 AI-Bulter `shared/lib/branch.ts`）。
//
// 纯函数模块：不 import `nsh`，可由 `node --test` 直接断言。

export interface BranchNodeLike {
  readonly id: string;
  readonly parentId?: string | null;
  readonly seq?: number;
  readonly createdAt?: number;
  readonly updatedAt?: number;
}

/** 兄弟分支信息，供 `n/m` 切换器使用。 */
export interface BranchInfo {
  sibling_ids: string[];
  /** 1-based 序号。 */
  sibling_index: number;
  sibling_count: number;
  child_count: number;
}

function seqOf(node: BranchNodeLike): number {
  return node.seq ?? 0;
}

function sortSiblings<T extends BranchNodeLike>(nodes: T[]): T[] {
  return [...nodes].sort(
    (left, right) =>
      seqOf(left) - seqOf(right) || (left.createdAt ?? 0) - (right.createdAt ?? 0),
  );
}

/** 列出同一父节点下的兄弟节点（按 seq 升序）。 */
export function listSiblingNodes<T extends BranchNodeLike>(
  nodes: readonly T[],
  parentId: string | null | undefined,
): T[] {
  const key = parentId ?? null;
  return sortSiblings(nodes.filter((node) => (node.parentId ?? null) === key));
}

/** 统计某节点的直接子节点数量。 */
export function countChildNodes(
  nodes: readonly BranchNodeLike[],
  nodeId: string,
): number {
  return nodes.filter((node) => (node.parentId ?? null) === nodeId).length;
}

/** 给定节点 id，返回其兄弟序号与子节点数量；节点不存在时返回 null。 */
export function findBranchInfo<T extends BranchNodeLike>(
  nodes: readonly T[],
  nodeId: string,
): BranchInfo | null {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) {
    return null;
  }
  const siblings = listSiblingNodes(nodes, node.parentId ?? null);
  const index = siblings.findIndex((item) => item.id === nodeId);
  return {
    sibling_ids: siblings.map((item) => item.id),
    sibling_index: index + 1,
    sibling_count: siblings.length,
    child_count: countChildNodes(nodes, nodeId),
  };
}

/** 从某节点出发，取该分支下 updatedAt 最新的叶子节点。 */
export function findLatestLeaf<T extends BranchNodeLike>(
  nodes: readonly T[],
  nodeId: string,
): T | null {
  const subtreeIds = new Set<string>([nodeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) {
      if (
        node.parentId &&
        subtreeIds.has(node.parentId) &&
        !subtreeIds.has(node.id)
      ) {
        subtreeIds.add(node.id);
        changed = true;
      }
    }
  }

  const parentIds = new Set<string>();
  for (const node of nodes) {
    if (node.parentId) parentIds.add(node.parentId);
  }
  const leaves = nodes.filter(
    (node) => subtreeIds.has(node.id) && !parentIds.has(node.id),
  );
  if (leaves.length === 0) {
    return null;
  }
  return leaves.reduce((latest, candidate) => {
    const cUpdated = candidate.updatedAt ?? candidate.createdAt ?? 0;
    const lUpdated = latest.updatedAt ?? latest.createdAt ?? 0;
    return cUpdated > lUpdated ||
      (cUpdated === lUpdated && seqOf(candidate) > seqOf(latest))
      ? candidate
      : latest;
  });
}

/** 当前分支消息链：从活跃节点回溯到根，按时间正序返回。 */
export function buildActivePath<T extends BranchNodeLike>(
  nodes: readonly T[],
  activeNodeId: string | null | undefined,
): T[] {
  if (!activeNodeId) {
    return [];
  }
  const nodeIndex = new Map(nodes.map((node) => [node.id, node]));
  const path: T[] = [];
  let cursor: string | null = activeNodeId;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node = nodeIndex.get(cursor);
    if (!node) {
      break;
    }
    path.push(node);
    cursor = node.parentId ?? null;
  }
  path.reverse();
  return path;
}

/**
 * 激活某个节点：对齐 AI-Bulter `activateNode` 语义——
 * 若目标节点本身有子节点，沿子分支继续下钻到 updatedAt 最新的叶子（与原版 store 行为一致），
 * 否则活跃叶就是它自己。返回整条活跃路径上的节点 id（从根到叶）。
 */
export function resolveActivationLeafId<T extends BranchNodeLike>(
  nodes: readonly T[],
  nodeId: string,
): string | null {
  const node = nodes.find((item) => item.id === nodeId);
  if (!node) return null;
  const leaf = findLatestLeaf(nodes, nodeId);
  return leaf?.id ?? nodeId;
}

/** 收集某节点的所有后代 id（含自身）。 */
export function collectSubtreeIds<T extends BranchNodeLike>(
  nodes: readonly T[],
  rootId: string,
): string[] {
  const ids = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) {
      const parent = node.parentId ?? null;
      if (parent !== null && ids.has(parent) && !ids.has(node.id)) {
        ids.add(node.id);
        changed = true;
      }
    }
  }
  return Array.from(ids);
}
