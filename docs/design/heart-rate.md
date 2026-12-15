# 心率接入：实现与接线指南

> 决策与取舍见 [`docs/adr/0003-heart-rate-ble.md`](../adr/0003-heart-rate-ble.md)。本文只写「代码在哪、契约是什么、怎么启用、怎么验」。

## 1. 文件地图

| 层 | 文件 | 职责 |
|---|---|---|
| 领域 | `crates/domain/src/heart_rate.rs` | 样本/区间/摘要/线格式/下采样；口径的唯一权威 |
| 领域 | `crates/domain/src/workout.rs` | `WorkoutDetail.heart_rate: Option<HeartRateSummary>` |
| 领域 | `crates/domain/src/ids.rs` | `hrs_` 前缀的 `HeartRateSessionId` |
| 壳（纯函数） | `apps/nsh-shell/src/lib/heartRate.ts` | 摘要、线格式、断档切分、图表几何、格式化 |
| 壳（存储） | `apps/nsh-shell/src/lib/heartRateRecorder.ts` | 每秒轮询、15 秒批量落盘、索引、崩溃恢复、30 场淘汰 |
| 壳（桥接契约） | `apps/nsh-shell/src/host/ble.ts` | `BleHeartRateBridge` 形状、注入校验、DTO 归一化 |
| 壳（渲染） | `apps/nsh-shell/src/components/HeartRateChart.tsx` | Canvas 折线图、区间图例 |
| 壳（渲染） | `apps/nsh-shell/src/components/HeartRateZoneBar.tsx` | 手表式区间条：五段等高色块 + 当前区间名 + 底沿上指三角（v2 口径） |
| 壳（界面） | `apps/nsh-shell/src/pages/session/HeartRateView.tsx` | 状态板卡片、抽屉（读数/曲线/区间/设备） |
| 壳（接线） | `apps/nsh-shell/App.tsx` | 记录器实例、开场开始、每秒 poll、结束时提交摘要 |
| 原生 | `apps/nsh-shell/ext/rein-ble/src/core/hrm.rs` | GATT `0x2A37` 字节解析 |
| 原生 | `.../src/core/stats.rs` | 记录、区间、摘要、线格式 |
| 原生 | `.../src/core/store.rs` | 每场一个 CSV，逐行 `sync_data` |
| 原生 | `.../src/ble.rs` | btleplug 扫描/连接/订阅/通知线程 |
| 原生 | `.../src/nshm.rs` | `#[native_module]` 导出面（feature `nsh`） |

## 2. 线上契约

### 2.1 训练结果里的摘要

`POST /v1/agenda` 的 `workout` 增加可选字段：

```json
{
  "title": "推日 · 4 个动作 16 组",
  "workout": {
    "exercises": [{ "name": "杠铃卧推", "sets": [{ "weight_kg": 60, "reps": 8, "warmup": false }] }],
    "heart_rate": {
      "sample_count": 4321,
      "started_at_ms": 1700000000000,
      "ended_at_ms": 1700005400000,
      "min_bpm": 88,
      "max_bpm": 178,
      "avg_bpm": 132,
      "max_hr_bpm": 190,
      "max_hr_source": "default",
      "zone_seconds": [180, 1200, 2100, 800, 40],
      "gap_seconds": 24,
      "contact_lost_samples": 3
    }
  }
}
```

约束：

- 字段名与 Rust `HeartRateSummary` 完全一致（snake_case）；`zone_seconds` 必须是 **5 个整数**，顺序固定（热身/燃脂/有氧/无氧/极限）。
- 没有心率数据时**省略整个键**，不要写 `"heart_rate": null`——`null` 会让「没有设备」和「设备没读到」在服务端落成同一条记录。
- 服务端无需迁移：`WorkoutDetail` 反序列化后原样进事件与投影。

### 2.2 本地落盘线格式

```json
{"v":1,"t":1700000000000,"s":[[0,72],[1001,73],[1000,74]]}
```

- `t` = 首条样本的 UTC 毫秒；`s` = `[相对上一条的毫秒差, bpm]`。
- 读取方必须拒绝：`v != 1`、空序列、负时间差、重复时间戳、bpm 越界。**不修复坏数据**——修复出来的曲线比没有更危险。
- 不存 `contact` / `rr_ms`；要存就升 `v`。

## 3. 三份实现的口径对照

任何一行改动都要三处同步，并更新本表。

| 规则 | Rust domain | TSX `heart_rate.ts` | nshm `stats.rs` | 测试 |
|---|---|---|---|---|
| 可信范围 25–250 | `MIN_BPM..=MAX_BPM` | 同 | 同 | `bpm_and_time_are_validated` / `measurement_is_filtered_when_unusable` |
| 断档 > 5 000 ms | `MAX_SAMPLE_GAP_MS` | 同 | `MAX_GAP_MS` | `gaps_are_not_counted_*` |
| 平均心率时间加权 | `weighted_bpm / tracked_ms` | 同 | 同 | `average_is_time_weighted_not_sample_weighted` |
| 接触丢失是屏障 | `!measurable` 跳过并计 gap | 同 | 同 | `contact_lost_samples_are_counted_but_not_timed` |
| 同毫秒留最后一条 | 排序后覆盖 | 同 | 同 | `recording_replaces_same_timestamp_and_rejects_older` |
| 区间下界闭区间 | `percent >= lower` | 同 | 同 | `zones_are_closed_at_the_lower_edge` / `zones_use_closed_lower_edges` |
| 最大心率 100–220 | `clamp` | 同 | 同 | `max_hr_resolves_with_a_source` |
| 没有可测样本 → 无摘要 | `None` | `null` | `None` | `summary_is_none_without_measurable_samples` |
| 线格式版本 | `WIRE_VERSION = 1` | 同 | 同 | `wire_round_trip_preserves_times_and_bpm` |

**为什么允许三份**：domain 是权威与将来服务端重算的入口；TSX 在 nshm 接入前负责即时显示；nshm 必须在设备线程上就地统计（不能等 JS）。三者的边界是「谁的结果被写进哪儿」：

- 训练结束时提交的是**壳侧摘要**（当前构建）；
- nshm 接入后，提交改为**宿主摘要**（`summary()` 的 JSON），壳与 domain 退回展示/校验角色。

## 4. 界面行为

### 4.1 状态板卡片（训练中）

| 状态 | 标题右侧 | 读数 | 下方 |
|---|---|---|---|
| `unsupported` | 未接入 | 不显示 | 桥接层缺失的原因（一行） |
| `idle` | 未连接 | 不显示 | 不显示（按钮本身就是入口） |
| `scanning` | 搜索中 | 不显示 | 「搜索中：…」+ 转圈 |
| `not-found` | 没找到 | 不显示 | 「没找到心率设备：…」 |
| `connecting` | 连接中 | 不显示 | 「连接中：正在连接 X…」+ 转圈 |
| `connected` + 有样本 | 实时 | 当前 bpm | 手表式区间条（等高五段色块 + 当前区间名 + 底沿三角，随心率在 50%–100% HRmax 连续滑动） |
| `connected` 但无样本 | 实时 | 不显示 | 区间条淡成图例（不写区间名、不画三角） |
| `error` | 连接失败 | 不显示 | 错误原因（一行） |

**不用占位符、不摆空状态**：没有读数就不画读数位——`—` 看着像「测出了 0」。读数、
区间条、区间时长都包在 `If` 里，只有真有数据才出现；空态不摆「还没有样本」这类空框。

**状态板只用区间条，不放迷你折线**：这格只有半行宽，折线太矮读不出东西；色块 +
当前档才是一眼可读的「此刻强度」（v2 的手表式样），完整曲线留给点开的抽屉。

### 4.2 抽屉

- 读数块：有 bpm 才出现（实时读数 + 同一枚手表式区间条 + 五档图例）；
- 本次曲线：有样本才画（窄屏 132pt / 宽屏 156pt），`live` 时最后一点有脉冲点；
- 区间时长：有结算摘要才出现（五条进度 + `mm:ss`，底部注明断档）；
- 设备：**常驻**，连接入口在这一块——名称/状态/按钮/失败原因/「数据默认只保存在本机」。
  搜索与连接时按钮里是一枚原生 `spin` 转圈（JS 那会儿正堵在同步的原生调用里，
  只有原生动画还在转）。

### 4.3 尺寸

- 竖屏：抽屉铺满安全区，`insetRight = 0`；
- 横屏/桌面分栏：抽屉只盖左栏，`insetRight = 右栏宽度`，看心率时还能按操作区（沿用 `SessionPage` 既有约定）；
- 图表所有尺寸由 `Canvas` 的 `size` 决定，不写死像素宽度，平板/桌面窗口拉伸不糊。

## 5. 启用真实蓝牙（当前被工具链挡住）

### 5.1 升级 Rust

```bash
rustup toolchain install 1.97.0
# 修改根目录 rust-toolchain.toml 的 channel，然后
cargo test --workspace
```

`nsh-core@0.8.1` / `nsh-base@0.8.1` 要求 rustc 1.97；仓库当前固定 1.96，这是**唯一**的硬阻塞。

### 5.2 接入 nshm

```bash
cd apps/nsh-shell
nsh add --path ext/rein-ble --features nsh,ble
```

`nsh add` 会写入 `nsh.json` 的 `dependencies` 并生成类型声明。然后：

```bash
nsh check        # 先校正与 nsh 0.8.1 的宏/类型差异
nsh run          # 桌面
nsh run --target android
```

### 5.3 把 nshm 包成桥接层

在 TSX 里加一个薄适配器（不要改 `host/ble.ts` 的契约）：

```tsx
import { HeartRateNative } from "rein-ble";
import { process } from "nsh";

const native = new HeartRateNative();
native.open(`${process.dataDir}/hr`);

globalThis.__REIN_HR__ = {
  scan: async (ms: number) => JSON.parse(native.scan(ms)),
  connect: async (id: string) => {
    const result = JSON.parse(native.connect(id));
    if (result.error) throw new Error(result.error);
  },
  disconnect: async () => { native.disconnect(); },
  status: () => JSON.parse(native.status()),
  drain: async () => JSON.parse(native.drain()),
  battery: async () => {
    const value = native.battery();
    return value < 0 ? null : value;
  },
};
```

> 这段代码**现在不能编译**（`rein-ble` 还没进 `nsh.json`，nshm 也要求 rustc 1.97）。它放在这里是启用清单的一部分，不是可运行示例。

`host/ble.ts::heartRateBridge()` 会校验注入对象的方法齐全，任何缺失都回退到 `unsupported`，不会让训练页崩溃。

### 5.4 Android

```toml
# ext/rein-ble/Cargo.toml（推荐：权限跟代码走）
[package.metadata.nsh.android]
permissions = [
  "android.permission.BLUETOOTH_SCAN",
  "android.permission.BLUETOOTH_CONNECT",
]
```

```json
{ "android": { "libraries": ["android/libs/btleplug.jar"] } }
```

1. 用 btleplug crate 里的 `src/droidplug/java` 编出 **jar**（Gradle），放到 `apps/nsh-shell/android/libs/btleplug.jar`。
2. 运行时权限：声明不弹窗。用 `nsh-platform-android`（库名 `nsh`）请求：

   ```rust
   let answers = nsh::permissions::request(&[
       "android.permission.BLUETOOTH_SCAN",
       "android.permission.BLUETOOTH_CONNECT",
   ]).await?;
   ```

   授权后再 `btleplug::platform::init(&mut env)`；`init` 要在主线程/Java 进入的线程上跑（classloader 可见）。
3. API ≤ 30 另需 `BLUETOOTH`、`BLUETOOTH_ADMIN`、`ACCESS_FINE_LOCATION`。
4. R8 keep：`com.nonpolynomial.**`、`io.github.geddygedgy.**`。
5. 真机调试：`nsh run --target android` 的 TSX 开发宿主**不会声明** nsh.json 的权限；权限相关验证必须走 `nsh package --target android --run` 打出的 APK。

## 6. 数据流细节

### 6.1 开场

```text
startSession / startSessionFromItem
  → beginHeartRate()
  → heartRecorder.start()（桥接层缺失则直接返回，状态 unsupported）
  → 写入 rein.hr.v1.active（空摘要占位）
```

### 6.2 每秒

```text
训练 tick（既有 1Hz effect）
  → if recording: pollHeartRate()
  → bridge.drain() → toHeartRateSample() → appendSample()
  → 每 15 秒或每 30 条 flush()：写 session.<id> + active（Storage 整表序列化，不逐条写）
  → heartSamples/heartBpm/heartStatus 信号更新 → 卡片与抽屉重绘
```

心率轮询失败**不抛**、不弹窗，只更新状态；训练计时不受影响。

### 6.3 结束

```text
saveSession
  → hrSummary = currentSummary()
  → workout.heart_rate = toHeartRatePayload(hrSummary)
  → await api.saveAgendaItem(...)          // 一次写入
  → await heartRecorder.finish(saved.item_id)
  → 写最终 wire + index，删除 active，断开设备
```

- 保存失败：仍然 `finish(null)`，样本留在本机，用户可回看；
- 一组都没完成：`discard()`，空训练不进历史。

### 6.4 启动恢复

```text
App() → heartRecorder.recover()
  → 读 active；有 wire 就解码、重算摘要、并入 index，删 active
  → 只保存，不续记（避免把隔夜的样本接成一条荒诞曲线）
```

## 7. 测试与验证

```bash
# 领域（110 passed，心率相关 14 个）
cargo test -p rein-domain

# 壳侧纯函数 + 记录器（194 passed，新增 17 个）
cd apps/nsh-shell && node --test tests/*.mjs

# 壳侧界面与 Canvas 渲染（87 个用例：86 passed / 1 skipped，新增 2 个）
cd apps/nsh-shell && nsh test

# 壳侧类型
cd apps/nsh-shell && nsh check

# nshm 核心（19 passed）
cargo test --manifest-path apps/nsh-shell/ext/rein-ble/Cargo.toml

# nshm BLE 传输可编译
cargo check --manifest-path apps/nsh-shell/ext/rein-ble/Cargo.toml --features ble

# 分层
node scripts/check-layering.mjs
```

真机清单见 ADR §10，验收标准也在那里，不重复。

## 8. 已知限制（不要在界面上假装没有）

1. **没有真实设备验证**：Windows/Android 都没跑过真心率带。
2. **状态要一路传到组件**：训练页曾经只给心率卡/抽屉传了 `narrow/open/onOpen/onClose`，
   于是不管桥接层在不在都显示「未接入 / 这个构建未接入蓝牙心率」。加字段时逐个传
   `view().heartRate.*`（属性是 getter，展开 `{...}` 会把 `open` 冻住）。
3. **Android 运行时权限**：清单声明 ≠ 已授权（12 起「附近设备」是运行时权限）。首次
   扫描时原生侧拉起系统弹窗，壳等 1.5 秒自动重试一次，用户点「允许」即可接上。
4. **组级心率没有**：`WorkoutSet` 没有时间戳，只能给整场摘要。
5. **本地样本不跨设备**：摘要随服务端同步，原始曲线只在本机；换手机看不到上一台机器的曲线。
6. **`Storage` 5 MB**：约 30 场 90 分钟训练；超出淘汰最旧。
7. **Web 目标没有心率**：Web Bluetooth 未接（需要用户手势与 HTTPS，且与原生路径不同）。
