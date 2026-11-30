<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import {
  cachedOsmTileSource,
  refreshOsmTileSource,
  warmOsmTileSource,
} from '@/services/osmTileSource'
import {
  OSM_MAX_BACKDROP_TILES,
  OSM_TILE_SOURCES,
  osmTilesForView,
  osmZoomForScale,
  type OsmCam,
  type OsmOrigin,
  type OsmTile,
  type OsmTileSource,
  type OsmViewport,
} from '@/utils/osm'

/**
 * OSM 底图瓦片层。
 *
 * 只负责「当前相机下铺哪几块瓦片」，相机本身仍归 RunPage：跟随 / 全览 /
 * 手势接管 / 运动方向朝上都与轨迹共用同一套参数，底图不会和轨迹、箭头、
 * 比例尺脱节。
 *
 * 瓦片是 <img> 而不是 SVG <image>：平移/旋转只改一层 CSS transform，
 * 浏览器可以整层合成；加载失败时把该块隐藏，hero 的暗色网格自然兜底，
 * 不画破图，也不假装地图已经就绪。
 *
 * 换级（缩放跨过整数级）时的三条规则：
 *  1. 捏合手势里不预取视口外的一圈（pinching → ring=0）：视口每帧都在变，
 *     边缘瓦片大概率不会落在最终视口里；可见块照常按新级别加载，抬手时已经清晰。
 *  2. 换级时把**上一帧那一层原样**垫在下面（backdrop）：瓦片数组不重算、DOM key
 *     不变，Vue 直接复用现有的 <img> 与已解码位图 —— 不重新发请求，也不会
 *     出现「旧图消失 → 网格 → 新图」的闪。
 *  3. 瓦片不做逐块淡入：整层新挂载时 250ms 的 opacity 动画会让整屏从网格闪一下
 *     （实测一次换级 45 块同时淡入）；缓存命中的图本来就该当场清晰。
 *
 * 瓦片源由 services/osmTileSource 择优（官方不可达时换 OSM 社区镜像）；
 * 整层连续失败时自动作废缓存重探一次，换网络后不用重进页面。
 */
const props = defineProps<{
  origin: OsmOrigin | null
  cam: OsmCam | null
  viewport: OsmViewport
  /** 双指捏合进行中：不预取视口外的余量圈 */
  pinching?: boolean
}>()

const emit = defineEmits<{ (e: 'ready-change', ready: boolean): void }>()

const ready = ref(false)
const source = ref<OsmTileSource>(cachedOsmTileSource() ?? OSM_TILE_SOURCES[0]!)
const rootEl = ref<HTMLElement | null>(null)

/** 正在垫在下面的上一级：瓦片数组是换级那一刻原样冻结的，不重算、不重发请求 */
const backdrop = shallowRef<{ z: number; tiles: OsmTile[] } | null>(null)
/** 最近完成的两级保留为隐藏合成层，往返缩放时直接复用已解码节点。 */
const cachedFrames = shallowRef<OsmFrame[]>([])
const CACHE_MAX_TILES = 128
let backdropTimer: number | null = null
/** 垫图最多挂 8s：当前级网络一直不来也要收，不能永远压着一层旧图 */
const BACKDROP_LIMIT_MS = 8000

let failures = 0
let refreshing = false
let lastRefreshAt = 0
/** 同一轮失败只在 30s 后重探，避免每块失败瓦片都打一轮探测 */
const REFRESH_COOLDOWN_MS = 30_000
/**
 * 每块瓦片的布局样式按瓦片缓存（见 tileStyle）：原点变了才需要重算。
 */
const styleCache = new Map<string, Record<string, string>>()
let recountFrame: number | null = null

interface OsmFrame {
  originKey: string
  zoom: number
  tiles: OsmTile[]
}

let previousFrame: OsmFrame | null = null

const viewportDpr = (): number =>
  typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1

/** 相机对应的目标级别（含 HiDPI 补偿） */
const wantedZoom = computed(() => {
  if (!props.origin || !props.cam) return null
  return osmZoomForScale(props.cam.scale, props.origin.lat, viewportDpr())
})

/**
 * 当前显示的级别。
 *
 * 不做手势冻结：新级别在捏合途中就开始加载，抬手时往往已经铺满，
 * 「放大完等很久才清晰」才真的消失。换级的视觉连续性由下面「上一帧原样垫底」
 * 保证 —— 旧 <img> 复用、不重发请求，所以中途换级也不会闪。
 */
const shownZoom = ref<number | null>(null)
watch(
  wantedZoom,
  (z) => {
    if (z != null) shownZoom.value = z
  },
  { immediate: true },
)

onMounted(() => {
  updateTransforms()
  void warmOsmTileSource().then((s) => applySource(s))
  void nextTick(syncComplete)
})

onBeforeUnmount(() => {
  stopBackdrop()
  if (recountFrame != null) cancelAnimationFrame(recountFrame)
  if (ready.value) emit('ready-change', false)
})

function applySource(s: OsmTileSource): void {
  if (s.id === source.value.id) return
  source.value = s
  resetProgress()
  void nextTick(syncComplete)
}

/** 原点变化（新的一次跑步）= 之前加载过的瓦片与本场无关，署名也要先收回 */
watch(
  () => (props.origin ? `${props.origin.lat},${props.origin.lon}` : ''),
  (next, prev) => {
    if (next === prev) return
    resetProgress()
  },
)

function resetProgress(): void {
  failures = 0
  styleCache.clear()
  previousFrame = null
  cachedFrames.value = []
  stopBackdrop()
  if (ready.value) {
    ready.value = false
    emit('ready-change', false)
  }
}

const frame = computed((): OsmFrame | null => {
  if (!props.origin || !props.cam || shownZoom.value == null) return null
  const tiles = osmTilesForView(props.origin, props.cam, props.viewport, {
    dpr: viewportDpr(),
    zoom: shownZoom.value,
    ring: props.pinching ? 0 : 1,
  })
  if (tiles.length === 0) return null
  const originKey = `${props.origin.lat},${props.origin.lon}`
  const zoom = tiles[0]!.z
  const previous = previousFrame
  if (
    previous &&
    previous.originKey === originKey &&
    previous.zoom === zoom &&
    previous.tiles.length === tiles.length &&
    previous.tiles.every((tile, i) => tile.key === tiles[i]!.key)
  ) {
    return previous
  }
  previousFrame = { originKey, zoom, tiles }
  return previousFrame
})

/** 相机每帧只更新合成层，不触发瓦片 vnode 的重新 patch。 */
function updateTransforms(): void {
  const cam = props.cam
  const root = rootEl.value
  if (!cam || !root) return
  const transform = `translate3d(${cam.tx.toFixed(2)}px, ${cam.ty.toFixed(2)}px, 0) rotate(${cam.rot.toFixed(2)}deg) scale(${cam.scale})`
  for (const plane of root.querySelectorAll<HTMLElement>('.plane')) {
    plane.style.transform = transform
  }
}

watch(() => props.cam, updateTransforms, { flush: 'post' })

/** 瓦片边缘向右下多铺的比例：屏幕上一块 128–307px 时约 1–2 个屏幕像素 */
const SEAM_OVERLAP = 0.006

/**
 * 每块瓦片的布局样式按瓦片缓存。
 *
 * 瓦片的 left/top/size 只由「原点 + 级别 + 瓦片号」决定，与相机无关 ——
 * 平移/旋转/缩放时它们一个像素都不用改，只有平面那一层 transform 在变。
 * 但如果每次渲染都新建 style 对象，Vue 会把 4 个属性重新写一遍（80+ 块 × 4 =
 * 每帧几百次 style 写 + 样式重算），这正是拖动时「反应慢」的成本。
 * 缓存同一个对象后，patchProps 的 `next !== prev` 直接跳过整块样式。
 * 接缝余量写成固定比例（而不是 1/scale）：比例不随相机变，缓存才成立。
 */
function tileStyle(t: OsmTile): Record<string, string> {
  const hit = styleCache.get(t.key)
  if (hit) return hit
  const size = (t.size * (1 + SEAM_OVERLAP)).toFixed(2)
  const style = {
    left: `${t.left.toFixed(2)}px`,
    top: `${t.top.toFixed(2)}px`,
    width: `${size}px`,
    height: `${size}px`,
  }
  styleCache.set(t.key, style)
  return style
}

/**
 * 换级时把上一帧那一层原样挪到下面垫着。
 *
 * 关键在「原样」：`prev.tiles` 就是上一帧渲染的数组，新的 `layers` 里 under 层的
 * key（瓦片 z/x/y）一个不变，Vue 复用同一批 <img> 节点与已解码位图 ——
 * 不触发重排重绘，也不重新发请求。新级别逐块盖上来，旧图不会瞬间消失。
 *
 * 但快速缩小会连续换级：刚换上的级别一块都还没到，就拿它顶掉「上一张已经
 * 有内容的垫图」，画面中心会直接掉到网格。所以旧级别完成度太低时保留现有垫图。
 */
watch(frame, (f, prev) => {
  if (!f) {
    stopBackdrop()
    return
  }
  if (!prev || prev.zoom === f.zoom) return
  if (prev.tiles.length === 0 || prev.tiles.length > OSM_MAX_BACKDROP_TILES) {
    stopBackdrop()
    return
  }
  if (backdrop.value != null) {
    const ratio = currentPlaneOkRatio(prev.zoom)
    if (ratio != null && ratio < 0.5) return
    rememberFrame(backdrop.value)
  }
  backdrop.value = { z: prev.zoom, tiles: prev.tiles }
  if (backdropTimer != null) clearTimeout(backdropTimer)
  backdropTimer = window.setTimeout(() => {
    backdropTimer = null
    stopBackdrop(true)
  }, BACKDROP_LIMIT_MS)
})

/**
 * 换级前（watcher 的 pre 时机）读当前这一层已经真正落位的比例。
 * 只用于判断「旧的这一级值不值得拿来当垫图」，读一次几十个 data-state，很便宜。
 */
function currentPlaneOkRatio(z: number): number | null {
  const root = rootEl.value
  if (!root) return null
  const plane = root.querySelector<HTMLElement>('.plane.current')
  if (!plane || plane.dataset.z !== String(z)) return null
  const imgs = plane.querySelectorAll<HTMLImageElement>('.tile')
  if (imgs.length === 0) return null
  let ok = 0
  for (const img of imgs) if (img.dataset.state === 'ok') ok += 1
  return ok / imgs.length
}

function rememberFrame(frame: { z: number; tiles: OsmTile[] }): void {
  if (!props.origin || frame.tiles.length === 0 || frame.tiles.length > CACHE_MAX_TILES) return
  const next = cachedFrames.value.filter((cached) => cached.zoom !== frame.z)
  next.push({
    originKey: `${props.origin.lat},${props.origin.lon}`,
    zoom: frame.z,
    tiles: frame.tiles,
  })
  while (next.length > 2 || next.reduce((sum, cached) => sum + cached.tiles.length, 0) > CACHE_MAX_TILES) {
    next.shift()
  }
  cachedFrames.value = next
}

function stopBackdrop(retain = false): void {
  if (retain && backdrop.value) rememberFrame(backdrop.value)
  backdrop.value = null
  if (backdropTimer != null) {
    clearTimeout(backdropTimer)
    backdropTimer = null
  }
}

/**
 * 当前层、垫图层和有限的隐藏缓存层统一渲染。层的 key 用瓦片级别（不是
 * under/current）：换级时同一个 DOM 节点从 current 变成 under/cached，瓦片 key
 * 也跟着不变，这样才复用已解码的 <img>。
 */
const layers = computed(() => {
  const f = frame.value
  if (!f) return [] as Array<{ id: 'cached' | 'under' | 'current'; z: number; tiles: OsmTile[] }>
  const out: Array<{ id: 'cached' | 'under' | 'current'; z: number; tiles: OsmTile[] }> = []
  const b = backdrop.value
  for (const cached of cachedFrames.value) {
    if (cached.originKey === f.originKey && cached.zoom !== f.zoom && cached.zoom !== b?.z) {
      out.push({ id: 'cached', z: cached.zoom, tiles: cached.tiles })
    }
  }
  if (b && b.z !== f.zoom && b.tiles.length > 0) out.push({ id: 'under', z: b.z, tiles: b.tiles })
  out.push({ id: 'current', z: f.zoom, tiles: f.tiles })
  return out
})

/**
 * 当前级的完成度只按 **DOM 里真实挂着** 的当前级瓦片统计（loaded/failed）。
 * 用 data-state 而不是每次 DOM 全扫：onUpdated 里扫几十张图会跟着相机每帧跑。
 */
function recount(): void {
  const root = rootEl.value
  const f = frame.value
  if (!root || !f) return
  const plane = root.querySelector<HTMLElement>('.plane.current')
  // Vue 还没把新级别 patch 到 DOM 时，别拿旧级别的完成度冒充新级别
  if (!plane || plane.dataset.z !== String(f.zoom)) return
  const imgs = plane.querySelectorAll<HTMLImageElement>('.tile')
  if (imgs.length === 0) return
  let ok = 0
  let failed = 0
  for (const img of imgs) {
    const st = img.dataset.state
    if (st === 'ok') ok += 1
    else if (st === 'fail') failed += 1
  }
  if (ok > 0 && !ready.value) {
    ready.value = true
    emit('ready-change', true)
  }
  // 九成落位（含失败块）就收垫图：留下的一两块通常是视口外的余量，不必等
  if (ok + failed < Math.max(4, Math.ceil(imgs.length * 0.9))) return
  stopBackdrop(true)
}

/** DOM 更新后补扫：缓存命中的图片可能在监听挂上之前就 complete，@load 不再触发 */
function syncComplete(): void {
  const root = rootEl.value
  const f = frame.value
  if (!root || !f) return
  const plane = root.querySelector<HTMLElement>('.plane.current')
  if (!plane || plane.dataset.z !== String(f.zoom)) return
  for (const img of plane.querySelectorAll<HTMLImageElement>('.tile')) {
    if (img.dataset.state === 'ok' || img.dataset.state === 'fail') continue
    if (!img.complete) continue
    if (img.naturalWidth > 0) img.dataset.state = 'ok'
    else {
      img.dataset.state = 'fail'
      img.style.visibility = 'hidden'
    }
  }
  recount()
}

/** 级别或块数变了（换级 / 拖进新瓦片）才补扫，不做每帧全 DOM 查询 */
watch(
  () => `${frame.value?.zoom ?? ''}/${frame.value?.tiles.length ?? 0}`,
  () => {
    void nextTick(syncComplete)
  },
)

function scheduleRecount(): void {
  if (recountFrame != null) return
  recountFrame = requestAnimationFrame(() => {
    recountFrame = null
    recount()
  })
}

function onLoad(e: Event): void {
  const img = e.target as HTMLImageElement
  if (img.dataset.state === 'ok') return
  img.dataset.state = 'ok'
  // 垫图命中缓存不能证明当前源可用，也别用它刷新当前级的完成度
  if (!img.closest('.plane.current')) return
  failures = 0
  scheduleRecount()
}

/**
 * 失败块隐藏，不把浏览器的破图图标留在轨迹下面；成功块照常显示。
 * 连续三块失败 = 这个源的网络路断了（而不是个别瓦片缺失），作废缓存重探。
 */
function onError(e: Event): void {
  const img = e.target as HTMLImageElement
  img.dataset.state = 'fail'
  img.style.visibility = 'hidden'
  // 垫图失败不算「当前源不可用」：它只是上一级缓存没命中，别反复触发探测
  if (!img.closest('.plane.current')) return
  failures += 1
  scheduleRecount()
  if (refreshing || failures < 3 || Date.now() - lastRefreshAt < REFRESH_COOLDOWN_MS) return
  refreshing = true
  lastRefreshAt = Date.now()
  void refreshOsmTileSource()
    .then((s) => applySource(s))
    .finally(() => {
      refreshing = false
    })
}
</script>

<template>
  <div v-if="frame" ref="rootEl" class="osm-tiles" aria-hidden="true">
    <div
      v-for="layer in layers"
      :key="layer.z"
      class="plane"
      :class="layer.id"
      :data-z="layer.z"
    >
      <img
        v-for="t in layer.tiles"
        :key="`${source.id}/${t.key}`"
        class="tile"
        :src="source.url(t.z, t.x, t.y)"
        :style="tileStyle(t)"
        :fetchpriority="layer.id === 'current' && t.visible ? 'high' : 'low'"
        alt=""
        draggable="false"
        decoding="async"
        @load="onLoad"
        @error="onError"
      />
    </div>
  </div>
</template>

<style scoped>
.osm-tiles {
  position: absolute;
  inset: 0;
  /* 1 = hero 网格（0）之上、轨迹 SVG（2）之下：缺失的瓦片露出网格，不露黑底 */
  z-index: 1;
  overflow: hidden;
  pointer-events: none;
}

.plane {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
  will-change: transform;
}

.plane.cached {
  visibility: hidden;
}

.tile {
  position: absolute;
  display: block;
  max-width: none;
}

/* 暗色档才是跑步页的「深色剧场」：官方 OSM 是浅色制图，每块原生瓦片做一次
   暗色映射（invert + hue-rotate 把陆地压暗、水域回到蓝、道路与标签提亮，
   再降饱和让橙色轨迹保持唯一的强调色）。滤镜挂在瓦片自己身上，平移/旋转时
   复用已栅格化的纹理，不重滤整张大地图；亮色档不加滤镜，直接显示官方浅色制图。 */
@media (prefers-color-scheme: dark) {
  .tile {
    filter: invert(1) hue-rotate(180deg) brightness(0.72) contrast(0.94) saturate(0.55);
  }
}
</style>
