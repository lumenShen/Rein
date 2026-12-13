// 跑步地图：MapLibre GL JS + OpenFreeMap（主路径），失败自动回 Canvas 兜底。
//
// 为什么是 WebView：NSH 没有原生地图组件；MapLibre Native 只有 Android/iOS，
// Windows 没有对应实现。WebView + MapLibre GL JS 是唯一一套代码覆盖 Windows + Android
// 的形态。瓦片来自 OpenFreeMap 的公共矢量瓦片：免费、无 key、允许商用、无 SLA；
// 它不经过我们的服务器，所以 2C2G 不承担瓦片流量。
//
// 失败策略：脚本/样式/瓦片都可能在离线或区域网络下失败。`onError` 或 8 秒内没有
// `ready` 就切 Canvas（网格 + 轨迹），跑步记录本身不受影响。
//
// 桥：
//   NSH → 页面：postMessage({type:"points"|"fit"|"follow", ...})
//   页面 → NSH：window.nsh.postMessage({type:"ready"|"error"})
//
// 性能：只发增量点；页面内用一个 GeoJSON MultiLineString 更新；相机只在
// 「跟随」时 easeTo，其它时候不动，避免和用户手势打架。

import { Text, View, WebView, effect, signal } from "nsh";
import type { WebViewRef } from "nsh";

import type { RunPoint } from "../../lib/run";
import { palette } from "../../theme";
import { RunMap } from "./RunMap";

/** 地图命令面：父组件每次 tick 只调 `setPoints`。 */
export interface RunMapApi {
  setPoints(points: readonly RunPoint[]): void;
  fit(): void;
  follow(lat: number, lon: number): void;
}

export interface RunMapLibreProps {
  readonly points: readonly RunPoint[];
  readonly height?: number;
  /** 沉浸背景模式：铺满父容器、无圆角，由外层浮层控制地图按钮与底部留白。 */
  readonly immersive?: boolean;
  /** 隐藏内置的右下角「跟随/全览」按钮（沉浸页放到顶栏下方，避免被抽屉挡住）。 */
  readonly hideControls?: boolean;
  /** 底部遮挡高度（pt，如抽屉高度），让全览与跟随视野落在抽屉上方的可见地图区。 */
  readonly bottomInset?: number;
  readonly mode?: "live" | "summary";
  readonly onReady?: (api: RunMapApi | null) => void;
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

const MAP_HTML = String.raw`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/maplibre-gl@4.7.1/dist/maplibre-gl.css">
<style>
  html,body,#map{margin:0;padding:0;height:100%;width:100%;background:#eef1f4}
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
  var follow = true;
  var map = null;
  var bottomPad = 28;

  function send(obj) {
    try { window.nsh.postMessage(JSON.stringify(obj)); } catch (e) {}
  }

  window.onerror = function (msg, src, line) {
    send({ type: 'error', message: 'js:' + msg + '@' + line });
  };

  send({ type: 'diag', message: 'boot maplibregl=' + (typeof maplibregl) });

  if (typeof maplibregl === 'undefined') {
    send({ type: 'error', message: 'maplibregl script failed to load' });
    return;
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

  function apply(next, fit) {
    if (!next || !next.length) return;
    var fresh = next.filter(function (point) { return point.t > lastT; });
    if (!fresh.length && !fit) return;
    points = points.concat(fresh);
    lastT = points[points.length - 1].t;
    if (!map || !map.getSource('track')) return;
    map.getSource('track').setData(featureCollection());
    map.getSource('ends').setData(endpoints());
    if (fit) {
      fitAll();
    } else if (follow && fresh.length) {
      var last = points[points.length - 1];
      map.easeTo({
        center: [last.lon, last.lat],
        padding: { top: 72, bottom: bottomPad, left: 24, right: 24 },
        duration: 700,
        essential: true
      });
    }
  }

  function fitAll() {
    if (!map || points.length === 0) return;
    var bounds = new maplibregl.LngLatBounds();
    for (var i = 0; i < points.length; i += 1) bounds.extend([points[i].lon, points[i].lat]);
    map.fitBounds(bounds, {
      padding: { top: 72, bottom: Math.max(28, bottomPad), left: 28, right: 28 },
      duration: 500,
      maxZoom: 17
    });
  }

  try {
    map = new maplibregl.Map({
      container: 'map',
      style: 'https://tiles.openfreemap.org/styles/liberty',
      center: [121.4737, 31.2304],
      zoom: 15,
      attributionControl: true,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false
    });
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
          paint: { 'line-color': '#0078f0', 'line-width': 4, 'line-opacity': 0.92 }
        });
      }
      if (!map.getSource('ends')) {
        map.addSource('ends', { type: 'geojson', data: endpoints() });
        map.addLayer({
          id: 'ends-dot', type: 'circle', source: 'ends',
          paint: {
            'circle-radius': ['case', ['==', ['get', 'role'], 'start'], 6, 5],
            'circle-color': ['case', ['==', ['get', 'role'], 'start'], '#ffffff', '#0078f0'],
            'circle-stroke-color': '#0078f0',
            'circle-stroke-width': 2
          }
        });
      }
      readySent = true;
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

  map.on('dragstart', function () { follow = false; });

  window.addEventListener('message', function (event) {
    var message;
    try { message = JSON.parse(event.data); } catch (e) { return; }
    if (message.type === 'points') {
      apply(message.points || [], message.fit === true);
    } else if (message.type === 'fit') {
      follow = false;
      fitAll();
    } else if (message.type === 'follow' && message.lat && message.lon) {
      follow = true;
      if (map) map.easeTo({
        center: [message.lon, message.lat],
        padding: { top: 72, bottom: bottomPad, left: 24, right: 24 },
        duration: 500
      });
    } else if (message.type === 'padding' && typeof message.bottom === 'number') {
      bottomPad = Math.max(28, message.bottom);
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

  // 响应式同步轨迹点：NSH 组件只执行一次，必须用 effect 监听 props.points / mapReady。
  effect(() => {
    const ready = mapReady();
    const pts = props.points;
    if (ready && pts.length > 0) {
      mapApi()?.setPoints(pts);
    }
  });

  const buildApi = (node: WebViewRef): RunMapApi => {
    let sent = -1;
    return {
      setPoints: (points) => {
        const fresh = points.filter((point) => point.tMs > sent);
        if (fresh.length === 0) return;
        sent = fresh[fresh.length - 1].tMs;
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
      fit: () => {
        if (typeof props.bottomInset === "number") {
          node.postMessage(JSON.stringify({ type: "padding", bottom: props.bottomInset }));
        }
        node.postMessage(JSON.stringify({ type: "fit" }));
      },
      follow: (lat, lon) => {
        if (typeof props.bottomInset === "number") {
          node.postMessage(JSON.stringify({ type: "padding", bottom: props.bottomInset }));
        }
        node.postMessage(JSON.stringify({ type: "follow", lat, lon }));
      },
    };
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
          html={MAP_HTML}
          baseUrl="https://tiles.openfreemap.org/"
          style={{ flex: 1, backgroundColor: c().fill1 }}
          scrollable={false}
          zoomable={false}
          onLoadStart={(e) => console.warn("RunMapLibre onLoadStart:", e.url)}
          onLoad={(e) => console.warn("RunMapLibre onLoad:", e.url)}
          onMessage={(event) => {
            let message: { type?: string; message?: string } = {};
            try {
              message = JSON.parse(event.data) as { type?: string; message?: string };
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
              // 页面就绪后补发当前轨迹并全览一次。
              mapApi()?.setPoints(props.points);
              mapApi()?.fit();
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
          <View
            role="button"
            accessibilityLabel="跟随"
            onPress={() => {
              const last = props.points[props.points.length - 1];
              if (last !== undefined) mapApi()?.follow(last.lat, last.lon);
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
          <View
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
