# rein-run（跑步 nshm）

跑步的原生侧：复用 `crates/run-engine` 的唯一引擎，负责轨迹与结算。
当前进度：引擎、注入 fix、轨迹 JSONL、实时/结束 JSON、**Windows `Geolocator`**
与 **Android `LocationManager`** 都已出点；TSX `RunBridge` 适配完成。
Android 已在 `rein_api35` 模拟器用 `adb emu geo fix` 验证（0.14 km/15 s）。
前台服务/锁屏长测还没做。
Windows 定位冒烟：`cargo run --example geolocator --features windows-location`。

## 构建

需要 rustc **1.97**（`nsh-core 0.8.1` 的 MSRV）：

```bash
cd apps/nsh-shell/ext/rein-run
cargo test
cargo check --features nsh
```

stable 1.96 会直接拒绝；不要在没有同步 CI 的情况下改
`rust-toolchain.toml`。

## 启用（下一步）

1. `# 已在 nsh.json 启用（若重装）nsh add --path ext/rein-run --features nsh,windows-location`。
2. 在 TSX 侧把 `RunTracker` 适配成 `RunBridge`（`globalThis.__REIN_RUN__`）。
3. Windows：`windows-location` feature + `Geolocator` 线程；Android：
   Kotlin 前台服务 + `LocationManager` + 权限。
4. 真机验收：锁屏 60 分钟、强杀恢复、断档、耗电。

## 线上接口

`start_run(data_dir, run_id, track_id, auto_pause)` →
`poll_live()` / `poll_points(since_ms)` / `set_paused_state(bool)` /
`finish_run(weight_kg)` / `cancel_run()` / `state()` / `inject(...)`。

`finish_run` 返回与 `workout.run` 同形的 `RunSummary` JSON；失败返回
`{"error": ...}`，本地轨迹仍可能已写盘。
