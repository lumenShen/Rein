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
 * OSM 使用政策：只取当前视口及一圈余量内的瓦片，最大 19 级，
 * 不做批量下载/预取；跨会话复用交给 WebView 的 HTTP 缓存。
 */

/** OSM 标准瓦片边长（CSS px） */
export const OSM_TILE_SIZE = 256
/** OSM 标准瓦片最大级别 */
export const OSM_MAX_ZOOM = 19
/** 再低就没有跑步场景可读的细节，且世界像素/瓦片数会失控 */
export const OSM_MIN_ZOOM = 2
/** 单帧最多铺多少块：超过就降一级（宁可略糊，也不一次打出上百个请求） */
const OSM_MAX_TILES = 64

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

/** 当前相机缩放（CSS px / 局部米）应取哪一级瓦片：让每块瓦片约 256 CSS px */
export function osmZoomForScale(scale: number, lat: number): number {
  if (!(scale > 0)) return OSM_MIN_ZOOM
  const cosLat = Math.cos((clampLat(lat) * Math.PI) / 180)
  const ideal = Math.log2((scale * WORLD_M * cosLat) / OSM_TILE_SIZE)
  return clamp(Math.round(ideal), OSM_MIN_ZOOM, OSM_MAX_ZOOM)
}

/**
 * 算出一个整数级下、当前视口（含一圈瓦片余量）覆盖的瓦片。
 * `origin` 必须是轨迹首点 —— 与 RunPage 的局部坐标系同一个原点。
 */
function tilesAtZoom(origin: OsmOrigin, cam: OsmCam, viewport: OsmViewport, z: number): OsmTile[] {  const n = 2 ** z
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

  // 四周多铺一圈：手势拖动时新瓦片已经在画面外就位，不会露出黑边
  const tx0 = Math.floor(minPxX / OSM_TILE_SIZE) - 1
  const tx1 = Math.floor(maxPxX / OSM_TILE_SIZE) + 1
  const ty0 = Math.max(0, Math.floor(minPxY / OSM_TILE_SIZE) - 1)
  const ty1 = Math.min(n - 1, Math.floor(maxPxY / OSM_TILE_SIZE) + 1)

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
      })
    }
  }
  return tiles
}

/**
 * 指定级别的瓦片（供缩放切换时保留「上一级」垫图）。
 * 与 osmTilesForView 同一个相机、同一个局部坐标系。
 */
export function osmTilesAtZoom(
  origin: OsmOrigin,
  cam: OsmCam,
  viewport: OsmViewport,
  z: number,
): OsmTile[] {
  return tilesAtZoom(origin, cam, viewport, clamp(Math.round(z), OSM_MIN_ZOOM, OSM_MAX_ZOOM))
}

/**
 * 当前相机下应显示的 OSM 瓦片。
 * 瓦片数量超过上限时降一级（瓦片边长 ×2、数量 ÷4），保护低端机的内存与网络。
 */
export function osmTilesForView(origin: OsmOrigin, cam: OsmCam, viewport: OsmViewport): OsmTile[] {
  if (!(cam.scale > 0) || !(viewport.width > 0) || !(viewport.winH > 0)) return []
  const want = osmZoomForScale(cam.scale, origin.lat)
  let tiles: OsmTile[] = []
  for (let z = want; z >= OSM_MIN_ZOOM; z -= 1) {
    tiles = tilesAtZoom(origin, cam, viewport, z)
    if (tiles.length <= OSM_MAX_TILES) return tiles
  }
  return tiles
}
