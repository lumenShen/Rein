// 跑步地图：MapLibre GL JS + OpenFreeMap（主路径），失败自动回 Canvas 兜底。
//
// 交互能力：
// - 桌面端：鼠标左键拖动平移、鼠标滚轮缩放、双击放大、右上角 ＋/－ 缩放键；
// - 移动端：单指拖动平移、双指捏合缩放（禁用意外旋转）、双击放大、跟随/全览一键定位；
// - 开跑前支持显示当前定位蓝点与精度光晕，点击「跟随」即平滑居中当前位置。
//
// 失败策略：主 CDN（jsdelivr）失败时自动回退 unpkg；脚本/样式/瓦片整体不可用或
// 10 秒内未 ready 时切到 Canvas（网格 + 轨迹），跑步记录本身不受影响。

import { Text, View, WebView, colorScheme, effect, reduceMotion, signal } from "nsh";
import type { WebViewRef } from "nsh";

import type { RunPoint } from "../../lib/run";
import { focusRing, palette } from "../../theme";
import { RunMap } from "./RunMap";

export interface RunMapLocation {
  readonly lat: number;
  readonly lon: number;
  readonly accM?: number | null;
}

/** 地图命令面：父组件每次 tick 只调 `setPoints`，手势/按钮走命令透传。 */
export interface RunMapApi {
  setPoints(points: readonly RunPoint[]): void;
  setLocation(lat: number, lon: number, accM?: number | null, center?: boolean): void;
  fit(): void;
  follow(lat: number, lon: number): void;
  zoomIn(): void;
  zoomOut(): void;
  requestBrowserLocate(): void;
  /** 系统「减弱动态效果」：地图相机平移 / 缩放直接落位。 */
  setReduceMotion(reduced: boolean): void;
}

export interface RunMapLibreProps {
  readonly points: readonly RunPoint[];
  /** 开跑前或实时当前位置（用于在地图上绘制定位蓝点与点击「跟随」定位）。 */
  readonly location?: RunMapLocation | null;
  readonly height?: number;
  /** 沉浸背景模式：铺满父容器、无圆角，由外层浮层控制地图按钮与底部留白。 */
  readonly immersive?: boolean;
  /** 隐藏内置的右下角「跟随/全览」按钮（沉浸页放到顶栏下方，避免被抽屉挡住）。 */
  readonly hideControls?: boolean;
  /** 底部遮挡高度（pt，如抽屉高度），让全览与跟随视野落在抽屉上方的可见地图区。 */
  readonly bottomInset?: number;
  readonly mode?: "live" | "summary";
  readonly onReady?: (api: RunMapApi | null) => void;
  /** 跟随态变化（用户拖动/缩放地图自动退出跟随，点「跟随」重新进入）。 */
  readonly onFollowChange?: (following: boolean) => void;
  /** 兜底浏览器定位结果回调（当原生定位不可用时由 WebView 补齐）。 */
  readonly onBrowserLocation?: (loc: RunMapLocation | null, error?: string) => void;
}

/** 地图的跨渲染状态：NSH 组件会因信号变化重跑，失败/就绪/Timer 必须活在组件外。 */
const mapFailed = signal(false);
const mapReady = signal(false);
const mapApi = signal<RunMapApi | null>(null);
let mapTimer: ReturnType<typeof setTimeout> | null = null;
let mapBuilt = false;

/** 打开/关闭跑步页时重置；同一个进程只存在一张地图。 */
export function resetRunMap(): void {
  if (mapTimer !== null) {
    clearTimeout(mapTimer);
    mapTimer = null;
  }
  mapFailed.set(false);
  mapReady.set(false);
  mapApi.set(null);
  mapBuilt = false;
}

// 注意：禁止用 `String.raw` 包装包含 `</script>` 的 HTML 模板字面量！
// 打包器会把模板里的 `</script>` 转义成 `<\/script>`；`String.raw` 会把反斜杠原样留进 HTML，
// 导致浏览器无法闭合外链 `<script src="...">`，把整段 `</head><body>...` 吞掉，地图永远超时兜底。
const MAP_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.css">
<style>
  html,body,#map{
    margin:0;padding:0;height:100%;width:100%;
    overflow:hidden;
    background:__RUN_MAP_BG__;
    touch-action:none;
    -ms-touch-action:none;
    overscroll-behavior:none;
    user-select:none;
    -webkit-user-select:none;
  }
  .maplibregl-ctrl-attrib{font-size:9px}
</style>
<script src="https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.js"></script>
</head>
<body>
<div id="map"></div>
<script>
(function () {
  var points = [];
  var lastT = -1;
  var currentLoc = null;
  var heading = null;
  var follow = true;
  var map = null;
  var bottomPad = 28;
  var reduceMotionFlag = false;
  var pendingFollow = null;
  var RUN_THEME = __RUN_MAP_THEME_JSON__;
  var EARTH_R = 6371000;

  function send(obj) {
    try { window.nsh.postMessage(JSON.stringify(obj)); } catch (e) {}
  }

  function setFollowState(next) {
    if (follow === next) return;
    follow = next;
    send({ type: 'followState', following: follow });
  }

  window.onerror = function (msg, src, line) {
    send({ type: 'error', message: 'js:' + msg + '@' + line });
  };

  function boot() {
    send({ type: 'diag', message: 'boot maplibregl=' + (typeof maplibregl) });
    if (typeof maplibregl === 'undefined') {
      send({ type: 'error', message: 'maplibregl script failed to load' });
      return;
    }
    initMap();
  }

  if (typeof maplibregl === 'undefined') {
    var fallbackCss = document.createElement('link');
    fallbackCss.rel = 'stylesheet';
    fallbackCss.href = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css';
    document.head.appendChild(fallbackCss);
    var fallbackScript = document.createElement('script');
    fallbackScript.src = 'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js';
    fallbackScript.onload = boot;
    fallbackScript.onerror = function () {
      send({ type: 'error', message: 'maplibregl script failed on both CDNs' });
    };
    document.head.appendChild(fallbackScript);
  } else {
    boot();
  }

  function coordinates() {
    var runs = [];
    var current = [];
    for (var i = 0; i < points.length; i += 1) {
      var point = points[i];
      if (i > 0 && point.brk) {
        if (current.length > 1) runs.push(current);
        current = [];
      }
      current.push([point.lon, point.lat]);
    }
    if (current.length > 1) runs.push(current);
    return runs;
  }

  function featureCollection() {
    var runs = coordinates();
    var features = runs.map(function (line) {
      return { type: 'Feature', geometry: { type: 'LineString', coordinates: line } };
    });
    return { type: 'FeatureCollection', features: features };
  }

  function endpoints() {
    var features = [];
    if (points.length > 0) {
      features.push({ type:'Feature', properties:{role:'start'}, geometry:{type:'Point',coordinates:[points[0].lon,points[0].lat]} });
      var last = points[points.length - 1];
      features.push({ type:'Feature', properties:{role:'end'}, geometry:{type:'Point',coordinates:[last.lon,last.lat]} });
    }
    return { type:'FeatureCollection', features: features };
  }

  function distanceM(lat1, lon1, lat2, lon2) {
    var toRad = Math.PI / 180;
    var phi1 = lat1 * toRad;
    var phi2 = lat2 * toRad;
    var dPhi = (lat2 - lat1) * toRad;
    var dLambda = (lon2 - lon1) * toRad;
    var a = Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
      Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
    return 2 * Math.asin(Math.sqrt(a)) * EARTH_R;
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    var toRad = Math.PI / 180;
    var phi1 = lat1 * toRad;
    var phi2 = lat2 * toRad;
    var dLon = (lon2 - lon1) * toRad;
    var y = Math.sin(dLon) * Math.cos(phi2);
    var x = Math.cos(phi1) * Math.sin(phi2) -
      Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  // 取最近一段有效位移（≥2.5m、不跨断档）作为行进方向，避免原地漂移乱转。
  function updateHeading() {
    if (points.length < 2) {
      heading = null;
      return;
    }
    var last = points[points.length - 1];
    if (last.brk) return;
    for (var i = points.length - 2; i >= 0 && i >= points.length - 40; i -= 1) {
      if (i + 1 < points.length && points[i + 1].brk) break;
      var prev = points[i];
      if (distanceM(prev.lat, prev.lon, last.lat, last.lon) >= 2.5) {
        heading = bearingDeg(prev.lat, prev.lon, last.lat, last.lon);
        return;
      }
    }
  }

  function userLocCollection() {
    if (points.length > 0) {
      var last = points[points.length - 1];
      return {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [last.lon, last.lat] } }]
      };
    }
    if (currentLoc && typeof currentLoc.lat === 'number' && typeof currentLoc.lon === 'number') {
      return {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [currentLoc.lon, currentLoc.lat] } }]
      };
    }
    return { type: 'FeatureCollection', features: [] };
  }

  function userHeadingCollection() {
    if (heading === null) return { type: 'FeatureCollection', features: [] };
    if (points.length > 0) {
      var last = points[points.length - 1];
      return {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: { bearing: heading },
          geometry: { type: 'Point', coordinates: [last.lon, last.lat] }
        }]
      };
    }
    return { type: 'FeatureCollection', features: [] };
  }

  function syncSources() {
    if (!map) return;
    if (map.getSource('track')) map.getSource('track').setData(featureCollection());
    if (map.getSource('ends')) map.getSource('ends').setData(endpoints());
    if (map.getSource('user-loc')) map.getSource('user-loc').setData(userLocCollection());
    if (map.getSource('user-heading')) map.getSource('user-heading').setData(userHeadingCollection());
  }

  function easeToLocation(lat, lon, ensureZoom) {
    if (!map) {
      pendingFollow = { lat: lat, lon: lon, ensureZoom: ensureZoom };
      return;
    }
    var opts = {
      center: [lon, lat],
      padding: { top: 72, bottom: Math.max(28, bottomPad), left: 24, right: 24 },
      duration: reduceMotionFlag ? 0 : 550,
      essential: true
    };
    if (ensureZoom && map.getZoom() < 15.5) {
      opts.zoom = 16;
    }
    map.easeTo(opts);
  }

  function apply(next, fit) {
    if (!next || !next.length) return;
    var fresh = next.filter(function (point) { return point.t > lastT; });
    if (!fresh.length && !fit) return;
    points = points.concat(fresh);
    lastT = points[points.length - 1].t;
    updateHeading();
    syncSources();
    if (fit) {
      fitAll();
    } else if (follow && fresh.length) {
      var last = points[points.length - 1];
      easeToLocation(last.lat, last.lon, false);
    }
  }

  function fitAll() {
    if (!map) return;
    if (points.length === 0) {
      if (currentLoc) {
        easeToLocation(currentLoc.lat, currentLoc.lon, true);
      }
      return;
    }
    var bounds = new maplibregl.LngLatBounds();
    for (var i = 0; i < points.length; i += 1) bounds.extend([points[i].lon, points[i].lat]);
    map.fitBounds(bounds, {
      padding: { top: 72, bottom: Math.max(28, bottomPad), left: 28, right: 28 },
      duration: reduceMotionFlag ? 0 : 500,
      maxZoom: 17
    });
  }

  function initMap() {
    try {
      map = new maplibregl.Map({
        container: 'map',
        style: RUN_THEME.style,
        center: currentLoc ? [currentLoc.lon, currentLoc.lat] : [121.4737, 31.2304],
        zoom: 15,
        minZoom: 3,
        maxZoom: 19,
        interactive: true,
        dragPan: true,
        scrollZoom: true,
        doubleClickZoom: true,
        touchZoomRotate: true,
        attributionControl: true,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false
      });
      if (map.touchZoomRotate && typeof map.touchZoomRotate.disableRotation === 'function') {
        map.touchZoomRotate.disableRotation();
      }
    } catch (e) {
      send({ type: 'error', message: String(e) });
      return;
    }

    var readySent = false;
    function ensureLayersAndReady() {
      if (readySent || !map) return;
      try {
        if (!map.getSource('track')) {
          map.addSource('track', { type: 'geojson', data: featureCollection() });
          map.addLayer({
            id: 'track-line',
            type: 'line',
            source: 'track',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': RUN_THEME.accent, 'line-width': 4, 'line-opacity': 0.92 }
          });
        }
        if (!map.getSource('ends')) {
          map.addSource('ends', { type: 'geojson', data: endpoints() });
          map.addLayer({
            id: 'ends-dot', type: 'circle', source: 'ends',
            paint: {
              'circle-radius': ['case', ['==', ['get', 'role'], 'start'], 6, 5],
              'circle-color': ['case', ['==', ['get', 'role'], 'start'], RUN_THEME.dotStroke, RUN_THEME.accent],
              'circle-stroke-color': RUN_THEME.accent,
              'circle-stroke-width': 2
            }
          });
        }
        if (!map.getSource('user-loc')) {
          map.addSource('user-loc', { type: 'geojson', data: userLocCollection() });
        }
        if (!map.getLayer('user-loc-halo')) {
          map.addLayer({
            id: 'user-loc-halo',
            type: 'circle',
            source: 'user-loc',
            paint: {
              'circle-radius': 18,
              'circle-color': RUN_THEME.accent,
              'circle-opacity': 0.18
            }
          });
        }
        if (!map.getSource('user-heading')) {
          if (!map.hasImage('user-heading-arrow')) {
            var arrowCanvas = document.createElement('canvas');
            arrowCanvas.width = 72;
            arrowCanvas.height = 72;
            var arrowCtx = arrowCanvas.getContext('2d');
            if (arrowCtx) {
              arrowCtx.translate(36, 36);
              arrowCtx.beginPath();
              arrowCtx.moveTo(0, -28);
              arrowCtx.lineTo(19, 23);
              arrowCtx.lineTo(0, 13);
              arrowCtx.lineTo(-19, 23);
              arrowCtx.closePath();
              arrowCtx.fillStyle = RUN_THEME.accent;
              arrowCtx.strokeStyle = RUN_THEME.dotStroke;
              arrowCtx.lineWidth = 5;
              arrowCtx.lineJoin = 'round';
              arrowCtx.fill();
              arrowCtx.stroke();
              map.addImage('user-heading-arrow', arrowCtx.getImageData(0, 0, 72, 72), { pixelRatio: 2 });
            }
          }
          map.addSource('user-heading', { type: 'geojson', data: userHeadingCollection() });
          map.addLayer({
            id: 'user-heading-arrow',
            type: 'symbol',
            source: 'user-heading',
            layout: {
              'icon-image': 'user-heading-arrow',
              'icon-size': 1,
              'icon-rotate': ['get', 'bearing'],
              'icon-rotation-alignment': 'map',
              'icon-allow-overlap': true,
              'icon-ignore-placement': true,
              'icon-anchor': 'center'
            }
          });
        }
        if (!map.getLayer('user-loc-dot')) {
          map.addLayer({
            id: 'user-loc-dot',
            type: 'circle',
            source: 'user-loc',
            paint: {
              'circle-radius': 6.5,
              'circle-color': RUN_THEME.accent,
              'circle-stroke-color': RUN_THEME.dotStroke,
              'circle-stroke-width': 2.5
            }
          });
        }
        readySent = true;
        syncSources();
        if (pendingFollow) {
          var target = pendingFollow;
          pendingFollow = null;
          easeToLocation(target.lat, target.lon, target.ensureZoom);
        }
        send({ type: 'ready' });
      } catch (e) {
        send({ type: 'diag', message: 'layer_err:' + String(e) });
      }
    }

    map.on('style.load', ensureLayersAndReady);
    map.on('load', ensureLayersAndReady);

    map.on('error', function (event) {
      var msg = (event && event.error && event.error.message) || 'map error';
      send({ type: 'diag', message: 'map_error:' + msg });
      if (!readySent) {
        send({ type: 'error', message: msg });
      }
    });

    map.on('dragstart', function () { setFollowState(false); });
    map.on('zoomstart', function (event) {
      if (event && event.originalEvent) setFollowState(false);
    });
  }

  function browserLocate() {
    if (!navigator || !navigator.geolocation) {
      send({ type: 'browserLoc', ok: false, error: '当前环境不支持浏览器定位' });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        var lat = pos.coords.latitude;
        var lon = pos.coords.longitude;
        var accM = typeof pos.coords.accuracy === 'number' ? pos.coords.accuracy : null;
        currentLoc = { lat: lat, lon: lon, accM: accM };
        syncSources();
        setFollowState(true);
        easeToLocation(lat, lon, true);
        send({ type: 'browserLoc', ok: true, lat: lat, lon: lon, accM: accM });
      },
      function (err) {
        send({ type: 'browserLoc', ok: false, error: (err && err.message) || '定位失败' });
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }
    );
  }

  window.addEventListener('message', function (event) {
    var message;
    try { message = JSON.parse(event.data); } catch (e) { return; }
    if (message.type === 'points') {
      apply(message.points || [], message.fit === true);
    } else if (message.type === 'location' && typeof message.lat === 'number' && typeof message.lon === 'number') {
      currentLoc = { lat: message.lat, lon: message.lon, accM: message.accM || null };
      syncSources();
      if (message.center === true) {
        setFollowState(true);
        easeToLocation(message.lat, message.lon, true);
      }
    } else if (message.type === 'fit') {
      setFollowState(false);
      fitAll();
    } else if (message.type === 'follow' && typeof message.lat === 'number' && typeof message.lon === 'number') {
      currentLoc = { lat: message.lat, lon: message.lon, accM: currentLoc ? currentLoc.accM : null };
      syncSources();
      setFollowState(true);
      easeToLocation(message.lat, message.lon, true);
    } else if (message.type === 'zoom' && typeof message.delta === 'number') {
      if (map) {
        var nextZoom = Math.max(3, Math.min(19, map.getZoom() + message.delta));
        map.easeTo({ zoom: nextZoom, duration: reduceMotionFlag ? 0 : 240, essential: true });
      }
    } else if (message.type === 'locate') {
      browserLocate();
    } else if (message.type === 'padding' && typeof message.bottom === 'number') {
      bottomPad = Math.max(28, message.bottom);
    } else if (message.type === 'motion') {
      reduceMotionFlag = message.reduced === true;
    } else if (message.type === 'ready') {
      send({ type: 'ready' });
    }
  });
})();
</script>
</body>
</html>`;

export function RunMapLibre(props: RunMapLibreProps) {
  const c = () => palette();
  const height = () => props.height ?? 190;
  const immersive = () => props.immersive === true;

  // 只起一次兜底计时：10 秒没有 ready 就切换到 Canvas 兜底（响应式 If 立即生效）。
  if (mapTimer === null && !mapReady() && !mapFailed()) {
    mapTimer = setTimeout(() => {
      mapTimer = null;
      if (!mapReady()) {
        console.warn("RunMapLibre timeout waiting for map ready");
        mapFailed.set(true);
        if (props.onReady) props.onReady(null);
      }
    }, 10_000);
  }

  // 响应式同步轨迹点与当前定位蓝点。
  effect(() => {
    const ready = mapReady();
    const pts = props.points;
    if (ready && pts.length > 0) {
      mapApi()?.setPoints(pts);
    }
  });

  let centeredInitialLoc = false;
  effect(() => {
    const ready = mapReady();
    const loc = props.location ?? null;
    if (ready && loc !== null) {
      const shouldCenter = !centeredInitialLoc && props.points.length === 0;
      centeredInitialLoc = true;
      mapApi()?.setLocation(loc.lat, loc.lon, loc.accM ?? null, shouldCenter);
    }
  });

  // 减弱动态效果（HIG 无障碍）：地图的跟随 / 全览 / 缩放直接落位，不做缓动平移。
  effect(() => {
    const ready = mapReady();
    const reduced = reduceMotion();
    if (ready) {
      mapApi()?.setReduceMotion(reduced);
    }
  });

  const buildApi = (node: WebViewRef): RunMapApi => {
    let sent = -1;
    const syncPadding = () => {
      if (typeof props.bottomInset === "number") {
        node.postMessage(JSON.stringify({ type: "padding", bottom: props.bottomInset }));
      }
    };
    return {
      setPoints: (points) => {
        // WebView 未 ready 前发出的消息会丢失且提前推进 sent，导致收起再展开后漏画旧轨迹。
        if (!mapReady()) return;
        const fresh = points.filter((point) => point.tMs > sent);
        if (fresh.length === 0) return;
        sent = fresh[fresh.length - 1].tMs;
        syncPadding();
        node.postMessage(
          JSON.stringify({
            type: "points",
            points: fresh.map((point) => ({
              t: point.tMs,
              lat: point.lat,
              lon: point.lon,
              brk: point.brk === true,
            })),
          }),
        );
      },
      setLocation: (lat, lon, accM = null, center = false) => {
        syncPadding();
        node.postMessage(JSON.stringify({ type: "location", lat, lon, accM, center }));
      },
      fit: () => {
        syncPadding();
        node.postMessage(JSON.stringify({ type: "fit" }));
      },
      follow: (lat, lon) => {
        syncPadding();
        node.postMessage(JSON.stringify({ type: "follow", lat, lon }));
      },
      zoomIn: () => {
        node.postMessage(JSON.stringify({ type: "zoom", delta: 1 }));
      },
      zoomOut: () => {
        node.postMessage(JSON.stringify({ type: "zoom", delta: -1 }));
      },
      requestBrowserLocate: () => {
        syncPadding();
        node.postMessage(JSON.stringify({ type: "locate" }));
      },
      setReduceMotion: (reduced) => {
        node.postMessage(JSON.stringify({ type: "motion", reduced }));
      },
    };
  };

  // 按当前调色板生成 WebView HTML：底图配色、背景与明暗样式都跟 palette / colorScheme 走，
  // 不再写死浅色十六进制与 liberty（深色模式打开暗色样式）。
  const mapHtml = () => {
    const theme = {
      background: c().mapBg,
      accent: c().accent,
      dotStroke: c().winBg,
      style:
        colorScheme() === "dark"
          ? "https://tiles.openfreemap.org/styles/dark"
          : "https://tiles.openfreemap.org/styles/liberty",
    };
    return MAP_HTML.replace("__RUN_MAP_BG__", theme.background).replace(
      "__RUN_MAP_THEME_JSON__",
      JSON.stringify(theme),
    );
  };

  return (
    <View
      style={
        immersive()
          ? { flex: 1, width: "100%", height: "100%", overflow: "hidden" }
          : { width: "100%", height: height(), borderRadius: 10, overflow: "hidden" }
      }
    >
      <If when={mapFailed()}>
        <RunMap
          points={props.points}
          height={height()}
          immersive={immersive()}
          bottomInset={props.bottomInset}
          mode={props.mode}
          accessibilityLabel="底图不可用，显示轨迹"
        />
      </If>
      <If when={!mapFailed()}>
        <WebView
          ref={(node: WebViewRef | null) => {
            if (node !== null && !mapBuilt) {
              mapBuilt = true;
              const next = buildApi(node);
              mapApi.set(next);
              if (props.onReady) props.onReady(next);
            }
          }}
          html={mapHtml()}
          baseUrl="https://tiles.openfreemap.org/"
          style={{ flex: 1, backgroundColor: c().fill1 }}
          scrollable={false}
          zoomable={false}
          onLoadStart={(e) => console.warn("RunMapLibre onLoadStart:", e.url)}
          onLoad={(e) => console.warn("RunMapLibre onLoad:", e.url)}
          onMessage={(event) => {
            let message: {
              type?: string;
              message?: string;
              following?: boolean;
              ok?: boolean;
              lat?: number;
              lon?: number;
              accM?: number | null;
              error?: string;
            } = {};
            try {
              message = JSON.parse(event.data) as typeof message;
            } catch {
              return;
            }
            if (message.type === "diag") {
              console.warn("RunMapLibre diag:", message.message ?? "");
            } else if (message.type === "ready") {
              mapReady.set(true);
              if (mapTimer !== null) {
                clearTimeout(mapTimer);
                mapTimer = null;
              }
              // 页面就绪后同步当前位置或已有轨迹。
              if (props.points.length > 0) {
                mapApi()?.setPoints(props.points);
                mapApi()?.fit();
              } else if (props.location) {
                centeredInitialLoc = true;
                mapApi()?.setLocation(
                  props.location.lat,
                  props.location.lon,
                  props.location.accM ?? null,
                  true,
                );
              }
            } else if (message.type === "followState" && typeof message.following === "boolean") {
              props.onFollowChange?.(message.following);
            } else if (message.type === "browserLoc") {
              if (message.ok === true && typeof message.lat === "number" && typeof message.lon === "number") {
                props.onBrowserLocation?.({
                  lat: message.lat,
                  lon: message.lon,
                  accM: message.accM ?? null,
                });
              } else {
                props.onBrowserLocation?.(null, message.error);
              }
            } else if (message.type === "error") {
              console.warn("RunMapLibre page error:", message.message ?? "unknown");
              mapFailed.set(true);
              if (props.onReady) props.onReady(null);
            }
          }}
          onError={(event) => {
            console.warn("RunMapLibre WebView error:", JSON.stringify(event));
            mapFailed.set(true);
            if (props.onReady) props.onReady(null);
          }}
        />
      </If>
      <If when={props.hideControls !== true}>
        <View
          class="flex-row items-center"
          style={{ position: "absolute", right: 8, bottom: 6, gap: 6 }}
        >
          <View hitSlop={10} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="跟随"
            onPress={() => {
              const last = props.points[props.points.length - 1];
              if (last !== undefined) {
                mapApi()?.follow(last.lat, last.lon);
              } else if (props.location) {
                mapApi()?.follow(props.location.lat, props.location.lon);
              } else {
                mapApi()?.requestBrowserLocate();
              }
            }}
            style={{
              paddingLeft: 8,
              paddingRight: 8,
              height: 24,
              borderRadius: 6,
              backgroundColor: c().glassBg,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 10 }}>跟随</Text>
          </View>
          <View hitSlop={10} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="全览"
            onPress={() => mapApi()?.fit()}
            style={{
              paddingLeft: 8,
              paddingRight: 8,
              height: 24,
              borderRadius: 6,
              backgroundColor: c().glassBg,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 10 }}>全览</Text>
          </View>
        </View>
      </If>
    </View>
  );
}
