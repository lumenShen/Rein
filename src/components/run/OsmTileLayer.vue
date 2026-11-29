<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, watch } from 'vue'

import {
  cachedOsmTileSource,
  refreshOsmTileSource,
  warmOsmTileSource,
} from '@/services/osmTileSource'
import {
  OSM_TILE_SOURCES,
  osmTilesAtZoom,
  osmTilesForView,
  type OsmCam,
  type OsmOrigin,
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
 * 瓦片源由 services/osmTileSource 择优（官方不可达时换 OSM 社区镜像）；
 * 整层连续失败时自动作废缓存重探一次，换网络后不用重进页面。
 */
const props = defineProps<{
  origin: OsmOrigin | null
  cam: OsmCam | null
  viewport: OsmViewport
}>()

const emit = defineEmits<{ (e: 'ready-change', ready: boolean): void }>()

const ready = ref(false)
const source = ref<OsmTileSource>(cachedOsmTileSource() ?? OSM_TILE_SOURCES[0]!)
const rootEl = ref<HTMLElement | null>(null)
/** 最近一个「已经铺满」的整数级：缩放切换时拿它当垫图，避免新级别加载期间露出网格 */
const settledZoom = ref<number | null>(null)
/** 正在垫在下面显示的上一级；新级别加载到阈值后收起 */
const underZoom = ref<number | null>(null)

let failures = 0
let refreshing = false
let lastRefreshAt = 0
/** 同一轮失败只在 30s 后重探，避免每块失败瓦片都打一轮探测 */
const REFRESH_COOLDOWN_MS = 30_000

onMounted(() => {
  void warmOsmTileSource().then((s) => applySource(s))
  void nextTick(syncLoadedFlags)
})

/**
 * 缓存命中的图片可能在事件监听挂上之前就 complete，@load 不再触发 ——
 * 这会让「当前级已经加载了多少块」的统计漏掉它们（影响垫图收起与就绪判断）。
 * 每次 DOM 更新后补扫一遍 complete 的图片，给它们补上 is-loaded 标记。
 */
function syncLoadedFlags(): void {
  const root = rootEl.value
  if (!root) return
  for (const img of root.querySelectorAll<HTMLImageElement>('.tile')) {
    if (img.complete && img.naturalWidth > 0) markLoaded(img)
  }
}

onUpdated(syncLoadedFlags)

function applySource(s: OsmTileSource): void {
  if (s.id === source.value.id) return
  source.value = s
  failures = 0
  settledZoom.value = null
  underZoom.value = null
  if (ready.value) {
    ready.value = false
    emit('ready-change', false)
  }
}

/** 原点变化（新的一次跑步）= 之前加载过的瓦片与本场无关，署名也要先收回 */
watch(
  () => (props.origin ? `${props.origin.lat},${props.origin.lon}` : ''),
  (next, prev) => {
    if (next === prev) return
    failures = 0
    settledZoom.value = null
    underZoom.value = null
    if (ready.value) {
      ready.value = false
      emit('ready-change', false)
    }
  },
)

onBeforeUnmount(() => {
  if (ready.value) emit('ready-change', false)
})

const frame = computed(() => {
  if (!props.origin || !props.cam) return null
  const tiles = osmTilesForView(props.origin, props.cam, props.viewport)
  if (tiles.length === 0) return null
  const { tx, ty, rot, scale } = props.cam
  return {
    tiles,
    zoom: tiles[0]!.z,
    transform: `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) rotate(${rot.toFixed(2)}deg) scale(${scale})`,
    /**
     * 相邻瓦片向右下多铺 1 个屏幕像素：旋转/缩放下瓦片边缘不会露出一条缝。
     * 除回 scale 是因为它写在 transform 之前的布局坐标里。
     */
    overlap: 1 / scale,
  }
})

/** 上一级的垫图：同一个当前相机、同一个局部坐标系，只是瓦片级别更粗 */
const underTiles = computed(() => {
  const z = underZoom.value
  const f = frame.value
  if (z == null || !f || !props.origin || !props.cam) return []
  const tiles = osmTilesAtZoom(props.origin, props.cam, props.viewport, z)
  /**
   * 跨多级缩放（跑步 z17 → 全览 z11）时旧级别的瓦片数会爆炸：
   * 40km 全览按 z17 铺要上万块。垫图只用于相邻一级（数量不超过当前级 2 倍、
   * 且最多 64 块）；跳级时宁可直接等新级别，也不把内存打穿。
   */
  if (tiles.length > Math.min(64, Math.max(24, f.tiles.length * 2))) return []
  return tiles
})

/** 两层统一渲染：垫图层在下、当前级在上，当前级加载到九成后垫图收起 */
const layers = computed(() => {
  const f = frame.value
  if (!f) return []
  const out: Array<{ id: 'under' | 'current'; tiles: typeof f.tiles }> = []
  if (underTiles.value.length > 0) out.push({ id: 'under', tiles: underTiles.value })
  out.push({ id: 'current', tiles: f.tiles })
  return out
})

/** 垫图从哪一刻开始计时：当前级久等不到时也要把垫图撤掉，不能永远挂着一层旧图 */
let underSince = 0

/**
 * 缩放到新级别时先保留上一级：新瓦片从网络取回要几秒，直接清掉会露出一整屏黑底。
 * 只认「已经铺满过」的级别，正在加载的中间级不会被拿来垫。
 */
watch(
  () => frame.value?.zoom ?? null,
  (z) => {
    const f = frame.value
    if (z == null || !f || !props.origin || !props.cam) return
    if (settledZoom.value == null || z === settledZoom.value || underZoom.value != null) return
    // 跳级时先算一下上一级要铺多少块：数量失控就不垫，等新级别自己出来
    const under = osmTilesAtZoom(props.origin, props.cam, props.viewport, settledZoom.value)
    if (under.length > Math.min(64, Math.max(24, f.tiles.length * 2))) return
    underZoom.value = settledZoom.value
    underSince = Date.now()
  },
)

/**
 * 当前级加载到九成（或垫图挂了 8 秒还没等到）就收垫图。
 * 阈值不能太低：一半就收起会把还没补位的几块直接露成明显缺口；
 * 九成时即便剩余瓦片慢，视觉上也只是边缘的小块网格。
 */
function evaluateLayers(): void {
  const root = rootEl.value
  const f = frame.value
  if (!root || !f) return
  const all = root.querySelectorAll('.plane.current .tile')
  const loaded = root.querySelectorAll('.plane.current .tile.is-loaded')
  if (all.length === 0) return
  const enough = loaded.length >= Math.max(4, Math.ceil(all.length * 0.9))
  const stale = underZoom.value != null && Date.now() - underSince > 8000
  if (!enough && !stale) return
  if (underZoom.value != null) underZoom.value = null
  settledZoom.value = f.zoom
}

/** 第一块瓦片落到画面上才亮 OSM 署名：地图没画出来时不说「有地图」 */
function markLoaded(img: HTMLImageElement): void {
  img.classList.add('is-loaded')
  // 垫图命中缓存不能证明当前源可用，别把当前级的失败计数冲掉
  if (img.closest('.plane.current')) failures = 0
  if (!ready.value) {
    ready.value = true
    emit('ready-change', true)
  }
  void nextTick(evaluateLayers)
}

function onLoad(e: Event): void {
  markLoaded(e.target as HTMLImageElement)
}

/**
 * 失败块隐藏，不把浏览器的破图图标留在轨迹下面；成功块照常显示。
 * 连续三块失败 = 这个源的网络路断了（而不是个别瓦片缺失），作废缓存重探。
 */
function onError(e: Event): void {
  const img = e.target as HTMLImageElement
  img.style.visibility = 'hidden'
  // 垫图失败不算「当前源不可用」：它只是上一级缓存没命中，别反复触发探测
  if (!img.closest('.plane.current')) return
  failures += 1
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
      :key="layer.id"
      class="plane"
      :class="layer.id"
      :style="{ transform: frame.transform }"
    >
      <img
        v-for="t in layer.tiles"
        :key="`${layer.id}/${source.id}/${t.key}`"
        class="tile"
        :src="source.url(t.z, t.x, t.y)"
        :style="{
          left: `${t.left.toFixed(2)}px`,
          top: `${t.top.toFixed(2)}px`,
          width: `${(t.size + frame.overlap).toFixed(2)}px`,
          height: `${(t.size + frame.overlap).toFixed(2)}px`,
        }"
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
/* 整层统一做暗色映射（一处 filter 而不是每块瓦片一份合成层）：
   OSM 标准瓦片是亮色制图，跑步页是深色剧场；invert + hue-rotate 把陆地压暗、
   水域回到蓝、道路与标签提亮，再降饱和让橙色轨迹保持唯一的强调色。 */
.osm-tiles {
  position: absolute;
  inset: 0;
  /* 1 = hero 网格（0）之上、轨迹 SVG（2）之下：缺失的瓦片露出网格，不露黑底 */
  z-index: 1;
  overflow: hidden;
  pointer-events: none;
  filter: invert(1) hue-rotate(180deg) brightness(0.72) contrast(0.94) saturate(0.55);
}

.plane {
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
  will-change: transform;
}

.tile {
  position: absolute;
  display: block;
  max-width: none;
  /* 入场只用一次性 keyframes，**不能**用「默认 opacity:0 + .is-loaded 才显示」：
     缓存命中的图片可能在 Vue 挂上 load 监听之前就 complete，事件永远不来，
     那块瓦片就会永远停在透明（实测：二次进入页面时缺一整块）。
     动画对未解码的图片没有伤害 —— 解码完成后直接以终态绘制。 */
  animation: tile-in var(--dur-base) var(--ease-standard);
}

@keyframes tile-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
</style>
