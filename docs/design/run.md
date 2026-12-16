# 跑步系统设计

> 状态：P0–P2a 已落地；P2b（MapLibre）/P3（轨迹同步 + 关闭守卫）/P4（Windows
> 定位）/P5（Android 前台服务）按 ADR 0004 推进。本文是文件与契约的索引。

## 1. 分层

```text
Android Kotlin RunService          Windows WinRT Geolocator
  （前台服务/通知/WakeLock）          （Geolocator，托盘常驻）
        │ fixed 1 Hz                        │
        └──────────────┬────────────────────┘
                       ▼
        ext/rein-run（nshm，待 rustc 1.97）
          └─ crates/run-engine（纯 Rust，唯一真源）
               ├ Core：精度/跳变/断档/自动暂停/配速
               ├ geo：Haversine / 分段 / 爬升
               └ summary：RunSummary + ACSM 热量
        │ JSON（live / points / finish）
        ▼
apps/nsh-shell
  ├ src/host/run.ts        桥接形状 + 校验
  ├ src/lib/runSession.ts  真实/回放数据源（同接口）
  ├ src/lib/run.ts         格式化/投影/线上摘要转换
  ├ src/pages/RunPage.tsx  沉浸页（复用课程状态页语言）
  ├ src/components/run/RunMap.tsx  Canvas 兜底地图
  └ App.tsx                入口/轮询/心率/保存
```

## 2. 线上契约

`POST /v1/agenda` 的 `workout` 新增可选 `run`（snake_case，见
`crates/domain/src/run.rs`）：

```json
"run": {
  "distance_m": 5230, "duration_s": 1830, "moving_s": 1790,
  "paused_s": 20, "auto_paused_s": 20, "auto_pause_count": 2,
  "avg_pace_s_per_km": 342, "best_pace_s_per_km": 330,
  "elevation_gain_m": 84, "elevation_loss_m": 79,
  "kcal": 412, "kcal_source": "acsm",
  "splits": [{"index":1,"distance_m":1000,"duration_s":342,
              "pace_s_per_km":342,"ascent_m":12,"suspect":false}],
  "gaps": {"count":1,"seconds":12,"meters":30},
  "track": {"id":"trk_...","points":4321,"encoding":"v1",
            "distance_m":5230,"synced":false,"bytes":48000},
  "goal": {"kind":"open"},
  "goal_achieved": null,
  "source": "gps", "algorithm": "rein_run_v1",
  "started_at_ms": 1700000000000, "ended_at_ms": 1700001830000
}
```

- 没有跑步时不写 `run` 键；`heart_rate` 可以同时存在。
- 轨迹点**不在**这条 JSON 里；`track.id` 指向 nshm/服务端 blob。
- 跨设备：`PUT /v1/run-tracks/{track_id}`（原子覆盖）与 `GET`（按需拉取），
  按账号隔离；详情页 `RunDetail` 在点开记录时才拉，拉不到显示「轨迹未同步」。
- `avg_pace_s_per_km` 由引擎写入，读取时不重算；`validate` 检查它与
  `distance_m`/`moving_s` 自洽（±1 秒）。
- 分段上限 60；尾段 ≥200 m；`suspect` = 段内 Δt≥30s 或速度 <0.4 m/s。

## 3. 引擎口径（v2 逐字移植）

| 规则 | 值 |
|---|---|
| 精度门 | 30 m（Windows 桌面无 GNSS，宿主实例放宽到 150 m；仍走跳变/防抖/断档闸门） |
| 采样窗口 | DT 10 s；最大跳 `max(40, 8×dt)` m |
| 陈旧/空窗 | 5 s / 10 s |
| 空窗分类 | slow <1.6667 m/s；fast；drop |
| 距离地板 | 0.5 m/s（只过滤距离，不过滤时间） |
| 配速 | ≥2 m 且 ≥0.8333 m/s，15 s 失效；EMA 0.7/0.3 |
| 自动暂停进入 | W10、3 点、跨度 6 s、保持 8 s、连续 3 次 |
| 自动暂停退出 | W6、2 点、跨度 3 s、保持 5 s、锚点 10 m、补距 ≤60 m |
| 防抖 | 4 点/3 段，转角 >90° 取前 3 点均值 |
| 距离 | Haversine R=6371000 |
| 分段 | 每公里；尾段 ≥200 m；按入账距离缩放 |
| 爬升 | altAcc>20m 丢；50m 重采样；中值窗 5；5m 迟滞；≥20 点、弦长 ≤200m |
| 热量 | ACSM `VO2=0.2v+0.9v·grade+3.5`；`kcal=VO2·kg·min/200` |
| 强度 | ≤330 s/km 高，≤450 中，否则低 |

测试：`cargo test -p rein-run-engine`（V1–V21 + 分段/爬升/结算）。

## 4. 页面与状态

`ready → running ⇄ paused → summary`；自动暂停是 `running` 的标志。

- 复用 `SessionPage` 的浮层、`surface.ts` 的卡片、`Drawer`/`HeartRateView` 的
  抽屉与 token；最大读数 44px（不照搬 v2 的 84px 暗色 hero）。
- 地图是圆角卡片；历史详情用静态缩略图（P6）。
- 无桥接层时用 `ReplayRunSource` 回放，页面显示「演示」角标；不冒充 GPS。
- 结算：可手填公里（改变 `distance_m` 与平均配速，`source` 变 `manual`），
  保存写一条 `POST /v1/agenda`，`source_entity_id=app:run:<started_at_ms>`，
  幂等键 `op_<uuid>`。

## 5. 心跳/心率

- 开跑同时 `HeartRateRecorder.start()`；跑步 tick 每秒 `poll()`。
- 结算时再拉一次，`workout.heart_rate` 与 `workout.run` 同一条写入。
- 热量优先 ACSM；无距离才由心率摘要/MET 兜底。
- 互斥：跑步与力量训练同一时刻只能有一个。

## 6. 地图

- 主路径（P2b）：WebView + MapLibre GL JS + OpenFreeMap style
  （当前从 unpkg 加载；后续改为打包进 App）
  （`https://tiles.openfreemap.org/styles/liberty`）。无 key、无自建瓦片、
  不占服务器流量；署名由 MapLibre 自动加。
- 主路径已实现：`RunMapLibre`（`postMessage` 增量点、跟随/全览、8 秒未就绪或
  `onError` 自动回兜底）；Windows WebView2 / Android WebView 真机未验证。
- 兜底（已实现）：`RunMap` 用 Canvas 画网格 + 轨迹 + 起终点 + 比例尺；
  1 Hz 重绘，不跑动画循环。
- 批量/离线不自建；OpenFreeMap 无 SLA，`styleUrl` 可配置切换。
- 历史详情不加载瓦片（P6）。

## 7. 关闭守卫（P3）

接口与语义见 ADR 0004 §6。实现落点：

- `src/lib/closeGuard.ts`：注册表 + 停止顺序/超时/失败（纯逻辑）。
- `src/components/CloseGuardDialog.tsx`：弹窗版式与动作。
- `App.tsx`：`<Window closeOnPress={false} onClosePress>` + `Application.on("quitRequest")`；
  一把 `live-task` 锁，`blocking()` 由跑步/力量训练实时决定。
- 服务端：`sessions` 租约/快照（与轨迹同步共用设备身份）——待做。

弹窗版式：

```text
有存在的任务未结束：
1. 户外跑 · 5.23 km
   正在记录 · 12:34 · GPS 良好
        [停止并保存]   [查看情况]
        [关闭程序]（灰）      [查看情况]（红/白字）
```

- 「关闭程序」= 依次停止并保存，全部成功才退出；失败不静默。
- viewer 不拦；owner 拦；owner 离线且本机是最后存活界面时以 custodian 拦。

## 8. 启用步骤（设备侧）

1. 本机已启用：`nsh.json` 依赖 `ext/rein-run`（features `nsh,windows-location`）；
   stable 1.100.1 满足 `nsh-core` 的 1.97 要求，不需要 nightly。
2. 启动时 `installNativeRunBridge()` 把 `RunTracker` 适配成 `__REIN_RUN__`；
   没有 nshm 的平台自动回放。
3. Windows 已接 `Geolocator` 轮询；Android：Kotlin 前台服务 + `LocationManager`
   + 权限（待做）。
4. 真机验收：锁屏 60 分钟、强杀恢复、断档、耗电、关闭守卫。

## 9. 测试

- `cargo test -p rein-run-engine`（14 + V1–V21）
- `cargo test -p rein-domain`（摘要校验/序列化）
- `cargo test -p rein-training-score --test run`（强度映射/有氧负荷）
- `cargo test -p rein-server --test agenda`（run 原样返回、不伪造力量分）
- `node --test tests/run.test.mjs`（格式化/投影/契约/回放）
- `nsh test tests/run-ui.test.tsx`（准备→开始→暂停→继续→结算）
- `nsh test tests/run-native.test.tsx`（nshm 注入 500 秒 → 结算；适配层）
- `nsh test tests/run-detail-app.test.tsx`（日程摘要 → 点开才拉轨迹）
- `cargo test -p rein-server --test run_tracks`（PUT/GET/账号隔离/删除账号清轨迹）
- `node --test tests/run-track.test.mjs`（PUT 形状、GET 解析、404）
- `nsh test tests/run-app-ui.test.tsx`（运动主页入口）
- `nsh test tests/close-guard-ui.test.tsx`（关闭守卫弹窗）

## 10. 已知缺口

- MapLibre 已接，但真实 WebView 的底图/离线未在 Windows/Android 上验收。
- 轨迹跨设备已实现（PUT/GET + 详情页）；远端 presence/租约、代管关闭还没做，关闭守卫目前只有本地锁。
- Windows `Geolocator` 已实测（桌面 69–79m 精度；通过宿主实例的 150m 精度门入账，
  不再被 30m 手机 GPS 门全部丢弃）；Android `LocationManager` 已在 `rein_api35`
  模拟器用 `geo fix` 出点；前台服务/锁屏长测还未做（目前进程被杀即停）。
- 跑步统计页（距离/配速趋势）与历史详情（P6）未做；目前只做了「不污染力量统计」。
