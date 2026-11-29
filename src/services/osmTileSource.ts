/**
 * OSM 瓦片源择优。
 *
 * 官方 `tile.openstreetmap.org` 在部分网络不可达（中国大陆常见），单一地址
 * 会让底图静默退回网格。这里按 `utils/osm` 的优先级探测三个同数据、同署名的
 * OSM 社区瓦片服务：官方 → 法国 HOT → 德国。
 *
 * 探测只取 z0 的世界地图瓦片（一张、~7KB），一次会话最多一次；选中结果缓存
 * 12 小时。检测到整层瓦片失败时（换网络/VPN 关闭）会把缓存作废重探。
 * 不做批量下载、不做离线预取 —— 只跟随当前视口，跨会话复用靠 WebView 的
 * HTTP 缓存。
 */

import { OSM_TILE_SOURCES, type OsmTileSource } from '@/utils/osm'

const CACHE_KEY = 'rein.run.osm.source.v1'
const CACHE_TTL_MS = 12 * 60 * 60 * 1000
/** 探测超时：官方源被墙时 TCP 可能挂很久，不能让它拖住整层底图 */
const PROBE_TIMEOUT_MS = 3500
/** z0 全球一张，各镜像都有，探测成本最低 */
const PROBE_Z = 0
const PROBE_X = 0
const PROBE_Y = 0

interface CachedSource {
  id: string
  at: number
}

let picked: OsmTileSource | null = null
let pending: Promise<OsmTileSource> | null = null

function findSource(id: string): OsmTileSource | null {
  return OSM_TILE_SOURCES.find((s) => s.id === id) ?? null
}

function readCache(): OsmTileSource | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const c = JSON.parse(raw) as CachedSource
    if (!c || typeof c.id !== 'string' || typeof c.at !== 'number') return null
    if (Date.now() - c.at > CACHE_TTL_MS) return null
    return findSource(c.id)
  } catch {
    return null
  }
}

function writeCache(source: OsmTileSource): void {
  try {
    const c: CachedSource = { id: source.id, at: Date.now() }
    localStorage.setItem(CACHE_KEY, JSON.stringify(c))
  } catch {
    /* 隐私模式 / 存储满：不缓存也能用，只是下次重新探测 */
  }
}

/** 同步读缓存：首帧就能用上次可用的源，不必等探测 */
export function cachedOsmTileSource(): OsmTileSource | null {
  if (picked) return picked
  const cached = readCache()
  if (cached) picked = cached
  return cached
}

function probe(source: OsmTileSource): Promise<OsmTileSource | null> {
  if (typeof Image === 'undefined') return Promise.resolve(source)
  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      img.onload = null
      img.onerror = null
      if (!ok) img.src = '' // 中断还在挂着的请求
      resolve(ok ? source : null)
    }
    timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS)
    img.onload = () => finish(true)
    img.onerror = () => finish(false)
    img.decoding = 'async'
    img.src = source.url(PROBE_Z, PROBE_X, PROBE_Y)
  })
}

async function resolveSource(): Promise<OsmTileSource> {
  const cached = readCache()
  if (cached) {
    picked = cached
    return cached
  }
  const results = await Promise.all(OSM_TILE_SOURCES.map((s) => probe(s)))
  const chosen = results.find((s): s is OsmTileSource => s != null) ?? null
  if (chosen) {
    picked = chosen
    writeCache(chosen)
    return chosen
  }
  // 全都不通：先用官方顶上（瓦片会失败并隐藏，网格兜底），但**不写 picked、
  // 不缓存失败** —— 下次进入页面或换网络后会重新探测。
  return OSM_TILE_SOURCES[0]!
}

/** 预热：RunPage 挂载即调用，开跑前就把可用源选好，避免首个落点才等探测 */
export function warmOsmTileSource(): Promise<OsmTileSource> {
  if (picked) return Promise.resolve(picked)
  if (pending) return pending
  pending = resolveSource().finally(() => {
    pending = null
  })
  return pending
}

/**
 * 整层瓦片连续失败时调用：作废缓存并重探（换网络 / VPN 开关）。
 * 与 warm 共用同一个并发闸门，不会同时发多轮探测。
 */
export function refreshOsmTileSource(): Promise<OsmTileSource> {
  try {
    localStorage.removeItem(CACHE_KEY)
  } catch {
    /* 存储不可用：下面照样重探 */
  }
  picked = null
  pending = null
  return warmOsmTileSource()
}
