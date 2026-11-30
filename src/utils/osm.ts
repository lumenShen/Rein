/**
 * OpenStreetMap 栅格底图几何（纯函数，无 DOM）。
 *
 * 跑步页的相机以「相对轨迹首点的局部米坐标」工作（东 +x / 南 +y），
 * 而 OSM 瓦片是 Web Mercator 的 256px 金字塔。这里把原点固定为轨迹首点，
 * 用同一套 Mercator 公式同时投影轨迹与瓦片四角 —— 底图、轨迹、箭头、
 * 比例尺因此共享一个坐标系，不需要为地图另建一套相机。
 *
 * 为什么不按等距圆柱近似：局部看两者只差一个 cos(lat) 常数因子，
 * 但 30km 以上的纵向跨度里 Mercator 的尺度漂移会让轨迹与底图错开几十米。
 * 轨迹本身已经用 haversine 单独记账，这里的投影只负责「画在哪」。
 *
 * 选级策略：宁可多取一级（瓦片被缩小），也不让瓦片被拉伸 —— 栅格瓦片
 * 放大是底图「模糊」的唯一来源。屏幕是 HiDPI（devicePixelRatio > 1）时
 * 再往上取 log2(dpr) 级，让每个瓦片在**设备像素**里也不超过原生 256px。
 * 代价是瓦片数量随 dpr 增加，所以用 OSM_MAX_TILES 兜底：超预算先去掉
 * 视口外的一圈余量，再逐级回退（大窗口上牺牲一点清晰度换请求数）。
 *
 * OSM 使用政策：只取当前视口及一圈余量内的瓦片，最大 19 级，
 * 不做批量下载/预取；跨会话复用交给 WebView 的 HTTP 缓存。
 */

/** OSM 标准瓦片边长（CSS px） */
export const OSM_TILE_SIZE = 256
/** OSM 标准瓦片最大级别 */
export const OSM_MAX_ZOOM = 19
/** 再低就没有跑步场景可读的细节，且世界像素/瓦片数会失控 */
export const OSM_MIN_ZOOM = 2
/**
 * 单帧最多铺多少块。
 *
 * 从前是 64：1440 宽屏在 z18 就需要 ~60 块，一旦超过就整级回退，
 * 底图以 2 倍拉伸显示（用户看到的「模糊」）。现在按「先去掉余量、
 * 再逐级回退」的顺序兜底，正常窗口不会因为预算而降级。
 */
export const OSM_MAX_TILES = 320
/** 垫图层（换级期间铺在下面的上一张图）的最大块数；更细的一级是当前级的 4 倍，超了就放弃垫图 */
export const OSM_MAX_BACKDROP_TILES = 320
/**
 * 允许的最大拉伸：选定级别后瓦片在设备像素里最多放大 20%。
 * 留一点余量是为了避免「刚好在整数边界」时为了 2% 的模糊多取一整级（块数 ×4）。
 */
const OSM_MAX_STRETCH = 1.2

const EARTH_RADIUS_M = 6_378_137
const WORLD_M = 2 * Math.PI * EARTH_RADIUS_M
/** Web Mercator 的纬度上限（±85.05112878°） */
const MERCATOR_MAX_LAT = 85.05112878

export interface OsmOrigin {
  lat: number
  lon: number
}

export interface OsmCam {
  scale: number
  rot: number
  tx: number
  ty: number
}

export interface OsmViewport {
  width: number
  /** 可见窗口上沿（相对 hero 顶部） */
  winTop: number
  winH: number
}

export interface OsmTile {
  /** 稳定 DOM key：跨瓦片回绕时仍以未回绕的 x 区分位置 */
  key: string
  z: number
  /** 回绕后的 x（0..2^z-1），用于 URL */
  x: number
  y: number
  /** 瓦片左上角（局部米坐标） */
  left: number
  top: number
  /** 瓦片边长（局部米坐标；屏幕边长 = size × cam.scale） */
  size: number
  /**
   * 是否落在可见窗口内（余量圈为 false）。
   * 浏览器按 fetchpriority 先取可见块：换级后画面中心先清晰，边缘后补。
   */
  visible: boolean
}

/**
 * OSM 瓦片源。
 *
 * 官方 tile.openstreetmap.org 在部分网络（含中国大陆）不可达，只挂官方会让
 * 底图静默变回网格。这里按优先级给三个同数据、同署名的 OSM 社区瓦片服务：
 * 官方 → 法国 HOT → 德国。选中结果会缓存 12 小时（见 services/osmTileSource），
 * 每次只取当前视口，不做批量下载或离线预取。
 */
export interface OsmTileSource {
  id: string
  /** 只用于诊断/日志，不上屏 */
  name: string
  url: (z: number, x: number, y: number) => string
}

export const OSM_TILE_SOURCES: readonly OsmTileSource[] = [
  {
    id: 'osm',
    name: 'OpenStreetMap',
    url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  },
  {
    id: 'osm-fr',
    name: 'OpenStreetMap France (HOT)',
    url: (z, x, y) => `https://a.tile.openstreetmap.fr/hot/${z}/${x}/${y}.png`,
  },
  {
    id: 'osm-de',
    name: 'OpenStreetMap Germany',
    url: (z, x, y) => `https://a.tile.openstreetmap.de/${z}/${x}/${y}.png`,
  },
]

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const clampLat = (lat: number): number => clamp(lat, -MERCATOR_MAX_LAT, MERCATOR_MAX_LAT)

/** 局部坐标的纵向压缩系数：Mercator 米 × cos(lat0) = 首点处的真实米 */
function localMercatorCos(origin: OsmOrigin): number {
  return Math.cos((clampLat(origin.lat) * Math.PI) / 180)
}

/**
 * Mercator 纵向函数 ln(tan(π/4 + φ/2))。
 * 只做差值，常数项无关；先夹到 ±85.05112878°，极点不会算出 Infinity。
 */
function mercatorY(lat: number): number {
  const rad = (clampLat(lat) * Math.PI) / 180
  return Math.log(Math.tan(Math.PI / 4 + rad / 2))
}

/** 经度差归一化到 [-180, 180)，跨 180° 经线的轨迹不会横向飞出地图 */
function deltaLon(lon: number, originLon: number): number {
  let d = lon - originLon
  if (d >= 180) d -= 360
  else if (d < -180) d += 360
  return d
}

/**
 * 经纬度 → 相对原点的局部米坐标（东 +x / 南 +y）。
 * 与 OSM 瓦片使用的 Web Mercator 完全同源：同一点在瓦片图层与轨迹图层里
 * 落在同一个位置上。
 */
export function projectLocal(origin: OsmOrigin, p: { lat: number; lon: number }): { x: number; y: number } {
  const cosLat = localMercatorCos(origin)
  const dLonRad = (deltaLon(p.lon, origin.lon) * Math.PI) / 180
  return {
    x: dLonRad * EARTH_RADIUS_M * cosLat,
    y: -(mercatorY(p.lat) - mercatorY(origin.lat)) * EARTH_RADIUS_M * cosLat,
  }
}

/**
 * 当前相机缩放（CSS px / 局部米）应取哪一级瓦片。
 *
 * `dpr` 是设备的 devicePixelRatio：屏幕是 1.5×/2× 时，一块 256px 的瓦片
 * 铺满 256 CSS px 会被放大到 384/512 设备像素 —— 这就是「底图总是糊的」。
 * 每级瓦片像素密度翻倍，所以往上取 log2(dpr) 级刚好让设备像素比 ≤1。
 */
export function osmZoomForScale(scale: number, lat: number, dpr = 1): number {
  if (!(scale > 0)) return OSM_MIN_ZOOM
  const cosLat = Math.cos((clampLat(lat) * Math.PI) / 180)
  const ideal = Math.log2((scale * WORLD_M * cosLat) / OSM_TILE_SIZE)
  const boost = Math.log2(clamp(dpr, 1, 2))
  // 允许 OSM_MAX_STRETCH 的余量，避免贴着整数边界时白白多取一级
  const z = Math.ceil(ideal + boost - Math.log2(OSM_MAX_STRETCH) - 1e-6)
  return clamp(z, OSM_MIN_ZOOM, OSM_MAX_ZOOM)
}

/**
 * 算出一个整数级下、当前视口覆盖的瓦片。
 *
 * `ring` 是视口外多铺几圈余量（手势拖动时新瓦片已就位，不露黑边）；
 * 预算紧张时调用方会传 0，只铺可见范围。`origin` 必须是轨迹首点 ——
 * 与 RunPage 的局部坐标系同一个原点。
 */
function tilesAtZoom(
  origin: OsmOrigin,
  cam: OsmCam,
  viewport: OsmViewport,
  z: number,
  ring: number,
): OsmTile[] {
  const n = 2 ** z
  const worldPx = OSM_TILE_SIZE * n
  const cosLat = localMercatorCos(origin)
  /** 一个瓦片像素对应多少局部米 */
  const mPerPx = (WORLD_M * cosLat) / worldPx

  // 原点在世界像素里的浮点位置（slippy map 的标准换算）
  const originPxX = ((origin.lon + 180) / 360) * worldPx
  const originPxY = ((1 - mercatorY(origin.lat) / Math.PI) / 2) * worldPx

  // 相机逆变换：屏幕坐标 → 局部米坐标。四角覆盖旋转后的可见矩形。
  const rad = (cam.rot * Math.PI) / 180
  const cr = Math.cos(rad)
  const sr = Math.sin(rad)
  const toLocal = (sx: number, sy: number): { x: number; y: number } => {
    const dx = (sx - cam.tx) / cam.scale
    const dy = (sy - cam.ty) / cam.scale
    return { x: cr * dx + sr * dy, y: -sr * dx + cr * dy }
  }

  const { width, winTop, winH } = viewport
  const corners = [
    toLocal(0, winTop),
    toLocal(width, winTop),
    toLocal(0, winTop + winH),
    toLocal(width, winTop + winH),
  ]

  let minPxX = Infinity
  let maxPxX = -Infinity
  let minPxY = Infinity
  let maxPxY = -Infinity
  for (const c of corners) {
    const px = originPxX + c.x / mPerPx
    const py = originPxY + c.y / mPerPx
    if (px < minPxX) minPxX = px
    if (px > maxPxX) maxPxX = px
    if (py < minPxY) minPxY = py
    if (py > maxPxY) maxPxY = py
  }

  // 可见范围（不含余量）：换级时用它给瓦片排优先级
  const vx0 = Math.floor(minPxX / OSM_TILE_SIZE)
  const vx1 = Math.floor(maxPxX / OSM_TILE_SIZE)
  const vy0 = Math.max(0, Math.floor(minPxY / OSM_TILE_SIZE))
  const vy1 = Math.min(n - 1, Math.floor(maxPxY / OSM_TILE_SIZE))

  const tx0 = vx0 - ring
  const tx1 = vx1 + ring
  const ty0 = Math.max(0, vy0 - ring)
  const ty1 = Math.min(n - 1, vy1 + ring)

  const tiles: OsmTile[] = []
  for (let ty = ty0; ty <= ty1; ty += 1) {
    for (let tx = tx0; tx <= tx1; tx += 1) {
      const x = ((tx % n) + n) % n
      tiles.push({
        key: `${z}/${tx}/${ty}`,
        z,
        x,
        y: ty,
        left: (tx * OSM_TILE_SIZE - originPxX) * mPerPx,
        top: (ty * OSM_TILE_SIZE - originPxY) * mPerPx,
        size: OSM_TILE_SIZE * mPerPx,
        visible: tx >= vx0 && tx <= vx1 && ty >= vy0 && ty <= vy1,
      })
    }
  }
  return tiles
}

export interface OsmFrameOptions {
  /** devicePixelRatio；默认 1 */
  dpr?: number
  /**
   * 强制级别（为空时按当前相机与 dpr 自动选级）。
   * 调用方已经决定要显示哪一级时传（例如换级期间保持锁定）。
   */
  zoom?: number | null
  /**
   * 视口外预取圈数，默认 1。捏合手势中传 0：视口每帧都在变，
   * 预取的边缘瓦片大概率不会落在最终视口里，白占带宽。
   */
  ring?: 0 | 1
}

/**
 * 当前相机下应显示的 OSM 瓦片。
 *
 * 选级永远从「不拉伸」的级别开始；瓦片数量超过上限时先去掉视口外的余量，
 * 仍然超就逐级回退 —— 大窗口上宁可略糊，也不一次打出上千个请求。
 */
export function osmTilesForView(
  origin: OsmOrigin,
  cam: OsmCam,
  viewport: OsmViewport,
  options: OsmFrameOptions = {},
): OsmTile[] {
  if (!(cam.scale > 0) || !(viewport.width > 0) || !(viewport.winH > 0)) return []
  const wanted = options.zoom ?? osmZoomForScale(cam.scale, origin.lat, options.dpr ?? 1)
  const z0 = clamp(Math.round(wanted), OSM_MIN_ZOOM, OSM_MAX_ZOOM)
  const ring = options.ring ?? 1
  for (let z = z0; z >= OSM_MIN_ZOOM; z -= 1) {
    if (ring > 0) {
      const withRing = tilesAtZoom(origin, cam, viewport, z, 1)
      if (withRing.length <= OSM_MAX_TILES) return withRing
    }
    const cover = tilesAtZoom(origin, cam, viewport, z, 0)
    if (cover.length <= OSM_MAX_TILES) return cover
  }
  // 极端视口（超宽 8K 等）：至少铺满可见范围，不再加余量
  return tilesAtZoom(origin, cam, viewport, OSM_MIN_ZOOM, 0)
}
