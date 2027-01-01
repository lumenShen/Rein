# Rein Android 真机 120fps 攻坚 — 任务交接全览

> 交接日期：2026-12-30  
> 面向：接手本任务的开发者（假设你对前序对话一无所知，本文自包含）  
> 当前状态：**部分完成，尚未达标**。玻璃丢失的观感问题已找到根因并验证修复方案，但**真机滚动帧率仍只有 ~10–25fps（目标 120fps）**，连「低档（无玻璃折射）」基线也只有 **~25fps**。最新 trace 已把瓶颈从 UI 线程定位到 RenderThread 的 `prepareTree`、10 层全宽 `GradualBlur` 模糊层与 `postAndWait` 同步阻塞。

---

## 1. 任务目标与不可逾越的硬约束

### 目标
- 在小米真机 `24069RA21C`（Redmi Turbo 3，代号 `peridot`，1220×2712，120Hz，**每帧预算 8.33ms**）上，让 Rein 各主要页面（日程日/周视图、运动/健身等）滚动达到 120fps 并消除根因热点。
- 保证 **「高 · 液态玻璃 4×」及底部导航玻璃**在真机上与基线观感一致（用户原话追问：「底部两个导航栏的glass surface玻璃呢？」）。

### 硬约束（红线）
1. **同效果优化**：不降画质档位、不替换材质、不做滚动降档、不改模糊半径与遮罩参数。
2. **验收指标不能只看平均 fps 或单一分位数**：必须核对：
   - 滑动期间 SurfaceFlinger `renderRate=120.00 Hz`（LTPO 空闲会降 60Hz，测滑动中 `renderRate` 才准）；
   - `DisplayPresentTime` 上屏间隔分布（`dpP50` / `dp120Pct` / `dpOver21Pct`）与真实上屏 `fps`；
   - UI 线程（注意 **framestats 指标口径陷阱**，见 §6.3）、RenderThread/GPU 耗时、掉帧分布；
   - **亲眼截图对比**玻璃观感：底部周期胶囊（`PillTrack`）、AI 输入条（`AiDock`）、TabBar + 主页左圆键、顶栏键的模糊与折射，必须与基线一致。
3. **包名隔离与数据安全**：
   - 正式包 **`com.gozaoo.rein.v3` 绝对不动**：不安装、不覆盖、不清数据、`am force-stop` / `gfxinfo reset` 也不能对它执行。
   - 所有安装、seed 注入、压测、清理只在独立测试包 **`com.gozaoo.rein.v3.perf`** 上进行。
4. **正式交付包洁净**：
   - 交付的正式包不能包含 `perfSeedUrl` 拉取 hook（当前工作区 Java 源码**本身不含** `perfSeedUrl`，hook 只加在 `.perf/real-java-*` 目录里）。
   - 正式包**不安装到真机**；验收只用 `.perf` 包。
5. **不要误伤工作区无关改动**：工作区有大量其他工作留下的未提交改动（AI 设置页、`src/host/**`、`apps/server/**`、`pdf_text.txt`、`App.tsx` 等），**不要 `git checkout .` / 回滚或删除它们**。

---

## 2. 真机环境、连接与当前状态

- **ADB 路径**：`C:\Users\Administrator\AppData\Local\Android\Sdk\platform-tools\adb.exe`（脚本里用 `process.env.LOCALAPPDATA + "/Android/Sdk/platform-tools/adb.exe"`）。
- **设备序列号**：`f924524f`（USB 在线，`adb devices` 可见）。
- **Git Bash 环境变量**：在 bash 里给 `adb shell` 传 `/data/local/tmp/...` 等路径参数前，务必 `export MSYS_NO_PATHCONV=1`，否则 Git Bash 会把路径转换成 Windows 盘符路径。
- **屏幕参数**：1220×2712，`density 480`（缩放 3×）。
- **功耗/频率状态**：手机曾热到 CPU7 95°C（thermal status 3），测试时已回落（电池 ~35°C、skin ~37.5°C）。持续滑动负载下实测：
  - CPU 中核 `scaling_cur_freq` 达 2.57GHz（硬件性能模式，`persist.sys.power.default.powermode=enhance`，`low_power=0`），**不是限频导致的慢**。
  - `freqLimitFlags=0x1c`（CPU0–2 `scaling_max_freq=2016000`），A/B 多轮对比时仍建议交错跑并留意机身温度。
- **手机对照基准（已实测，证明手机能跑满 120Hz）**：
  - 同一时刻打开系统「设置」`am start -a android.settings.SETTINGS`，连续上下滑动，`dumpsys SurfaceFlinger` 显示 `renderRate=120.00 Hz`；
  - `dumpsys gfxinfo com.android.settings`：**P50=6ms，P90=8ms，P99=11ms，Janky 0.03%，Missed Vsync=0**。
  - 结论：硬件、120Hz 模式、刷新率策略都没问题，瓶颈 100% 在 Rein 的视图与模糊渲染结构。
- **当前手机上 `.perf` 包装的是**：刚装的 `.perf/diag-bd.apk`（基于 HEAD `real-base.apk` + 带 `bdDiag` 统计日志的 `Backdrop.java`，无离屏 provider 改动），内部残留 seed 是 `low` 档、207 条日程。随时可以换包覆盖。

### 真机常用 UI 坐标（1220×2712 物理像素）
| 位置 | 坐标 / 说明 |
|---|---|
| 底部 Tab | `日程(149,2586)`、`运动(327,2586)`、`营养(505,2586)`、`AI(683,2586)`、`更多(861,2586)` |
| 「更多」→「设置」 | 先点 `更多`，再点设置项（搜索时限定 `y < 2420` 以免误点底部 Tab，参考坐标 `(674, 2319)`） |
| 日程「日 / 周」分段 | 在底部周期条区域（`1700 < y < 2450`）用 `uiautomator dump` 找精确文本「日」「周」 |
| 设置 →「外观与窗口」 | **尚未成功定位**（前序 `real-ab.mjs` 点完停在标题「我的与设置」，没进「外观与窗口」；如需测该页先重新 dump UI 树定位）。改画质档位目前**统一走 `perfSeedUrl` 改 `rein.glass.v1` 存储值**，更可靠。 |

---

## 3. 前因后果：已经解决 / 排除掉的坑（别重走弯路）

### 3.1 原始基线为什么慢（模拟器 → 真机差异）
窄屏高档玻璃原本每个玻璃面（一屏 6–10 个）各自在 Java 里用 `HardwareRenderer + ImageReader` 全尺寸拍一张背景再回读 CPU，再 2×2 下采样。一屏多次 GPU 同步 + CPU 拷贝，在模拟器/真机高档下 UI 线程 `uiP50` 高达 **70–92ms**（高档基线 `agenda-day` `uiP50≈82–92ms`）。
前序已做过的基础优化（HEAD 已包含一部分，工作区又加了一部分）：
- `Backdrop.java`（工作区改动）：对同几何的纯模糊层（`GradualBlur` 5 片叠层）引入 `SharedSlice` 共享录制背景 `RenderNode`，把「每个模糊片各录一遍窗口背景」降为「同几何只录一次」，并加了 `outsideClip` 子节点离屏剔除。
- 共享采图 provider 架构（HEAD 已有）：挂两个透明 `Shader` 作为 `GlassCaptureProvider`（`testID`: `glass-capture-top-list` / `glass-capture-top` 与 `glass-capture-bottom`，`renderScale=0.25`），由 Rust `Shaders::provide_backdrop` 把一张 provider 图片切成各 consumer（`sharedBackdrop`）的子矩形分发。
- **关键机制（必懂）**：`apps/nsh-shell/vendor/nsh-platform-android/src/encode.rs:380`（**这是 HEAD 原有逻辑，不是本轮新增**）：
  ```rust
  if crate::shader::is_capture_consumer(l) {
      bits &= !(1 << nsh_core::shader::ShaderInput::Backdrop.index());
  }
  ```
  即 **`sharedBackdrop` consumer 的 `Backdrop` 输入位被清掉，它们自己不拍背景，完全依赖 provider 分发像素**。一旦 provider 不产图（`picture == null`），consumer 的 backdrop 纹理为空，玻璃就会**失去模糊和折射、退化成半透明实色片**——这就是用户看到「底部两个导航栏 glass surface 玻璃没了」的机制。

### 3.2 废弃方案：`HardwareRenderer.notifyFramePending()`（工作区 `Pictures.java` 当前就是这个坏版！）
- 本轮曾尝试 `notifyFramePending()` + `ImageReader.OnImageAvailableListener` 的异步拍图。
- **真机实测失败（Android 17 / HyperOS）**：独立 `RenderNode` 经 `renderer.setContentRoot(node)` 挂到离屏 `HardwareRenderer` 时，只调 `notifyFramePending()` **没有任何父节点拉动重绘，永远不产帧**（`inFlight` 永久为 true，10 秒 0 次 `onImageAvailable`）。
- 后果：provider 永远交不出 `picture`，而 consumer 的 `Backdrop` 位已被 `encode.rs` 清掉 → 顶部与底部所有 `sharedBackdrop` 玻璃集体丢失模糊/折射。
- **注意：工作区 `apps/nsh-shell/vendor/nsh-platform-android/java/com/longbridge/nsh/Pictures.java` 目前仍是这个坏版本，且 `dist/android-perf/Rein.apk` 和 `dist/android-perf-id/Rein.apk` 里打包的也是这个坏版 Java！不能直接交付。**

### 3.3 已验证能恢复玻璃的方案：`FrameRenderRequest` + `setFrameCommitCallback`
- 参考实现：**`.perf/diag-java-opt/Pictures.java`**（配套同目录 `.perf/diag-java-opt/Box.java` 等，打成的真机验证包是 **`.perf/diag-opt.apk`**）。
- 原理（已在真机验证玻璃恢复）：
  - UI 线程：`node.beginRecording` + `canvas.scale(scale, scale)` + `Pictures.drawBehind` 录制好 `node`，然后
    `renderer.createRenderRequest().setWaitForPresent(false).setFrameCommitCallback(frameExecutor, commitCallback).syncAndDraw()`。
  - `frameExecutor` 把任务 post 到自建 `HandlerThread`（`callbackHandler`）。在 commit 回调里 `reader.acquireLatestImage()`，按 `rowStride` 拷成紧凑像素进**复用的 direct `ByteBuffer` 池（`ConcurrentLinkedQueue<ByteBuffer>`）**，立刻 `image.close()`（不再注册 `OnImageAvailableListener`，避免双重回调竞争）。
  - `mainHandler.post` 回主线程调 `Native.shaderInput(handle, shaderInputId, shaderInputKind, tight, w, h, false)`（**仅当 `gen == asyncGen && asyncMode && tight != null`**），`finally` 中归还 ByteBuffer 到池、`pictureInFlight.set(false)`，若 `picturePending` 则 CAS 抢占并直接调 `requestRender()`。
  - 修掉旧代码 `gen != asyncGen` 早退导致 `pictureInFlight` 永久卡死的问题。
  - `setWaitForPresent(false)` 只关掉了 present fence 的 `fence()` 等待，**`syncAndDraw()` 本身的 `syncAndDrawFrame` 是否阻塞需要留意（见 §6）**。
- 真机验证证据：logcat 出现 `delivered id=104 305x64 wf=true`，native tag `nsh` 日志 `[glass] provider 104 pic 305x64 consumers=9 served=2 skipped=7`（`skipped` 主要是另一高度条带不重叠的 consumer，正常互斥）。截图 `.perf/shots/diag-async-test.png`、裁剪图 `.perf/diag-crop-bottom.png` 已肉眼确认底部周期胶囊、AI 输入条、左圆键模糊与折射恢复。

---

## 4. 代码改动现状与「dex ↔ .so 协议配对红线」

### 4.1 本轮性能相关改动清单（未提交）
| 文件 | 状态与内容 |
|---|---|
| `apps/nsh-shell/src/app.tsx` | 3 处 `glassCaptureActive()` 改为 `glassCaptureActive() && glassRefracts()`：低/中档不挂 provider、不开 `captureGlass`，避免白做截帧回读 |
| `vendor/nsh-platform-android/src/encode.rs` | 在 `SHADER` 命令 `inputs` 位掩码之后**多写了一个 float `capture_scale`**（provider 为 `render_scale`，其他为 1.0） |
| `vendor/nsh-platform-android/src/shader.rs` | `provide_backdrop` 支持 `cap_scale`：provider 图直接按 `render_scale` 在 GPU 渲染缩尺，Rust 侧按缩放后的像素坐标 `px0/py0/px1/py1` 切子矩形、算 hash、直接 `copy_rect`（**去掉了原来的 CPU 2×2 `downsample_2x2_rect`**），再 `view.set_input(...)` |
| `java/.../Mounter.java` | 在 `SHADER` 分支多 `b.getFloat()` 读 `captureScale`，传给 `Box.setShader(...)` |
| `java/.../Box.java` | `setShader` 多收 `captureScale` 存为 `shaderCaptureScale`；`picture()` 中当 `backdrop && shaderCaptureScale < 1f` 时走 `backdropPictures.takeAsync(outW, outH, scale, ...)` |
| `java/.../Pictures.java` | **当前是坏版 `notifyFramePending` + `OnImageAvailableListener`**，需用 §3.3 的实现替换并清理 |
| `java/.../Backdrop.java` | 新增 `SharedSlice` 同几何模糊层共享背景 `RenderNode`、`sharedPool`/`sharedReset` 生命周期清理、`clipScratch` 离屏子 View 剔除（相对 HEAD 共 +171 行） |
| `scripts/build-android-apk.mjs` | 新增 `--id <packageId>`（默认仍是 `com.gozaoo.rein.v3`）、`--no-runtime-dex`；默认调 `compileAndInjectAndroidRuntime` 把 vendor Java 重编成 `classes.dex` 注入 APK 并用正式 keystore 重签名 |
| `scripts/android-runtime-dex.mjs`（新文件） | `compileAndInjectAndroidRuntime({apkPath, javaDir, root, props})`：javac + d8 + 替换 dex（保持 zipalign）+ `apksigner.bat` 签名（已处理 Windows `.bat` 调用） |

> Rust `host.rs` 在 `git status` 里显示 M，但 `git diff --numstat` 为空（仅行尾差异），无实质改动。

### 4.2 dex 与 `libnsh.so` 协议配对（**最容易踩的致命坑**）
本轮改了 `SHADER` 二进制挂载协议：在 `inputs`（int）后插了一个 `captureScale`（float）。
- **opt Java + base `.so`**：opt Java 的 `Mounter` 会多读 4 字节 float，把下一个命令的字节吃掉 → 挂载错乱 / crash。
- **base Java + opt `.so`**：`.so` 多写了 4 字节没人读 → 字节流错位 → 同样坏。
- 另外 `shader.rs` 的 `provide_backdrop` 尺寸计算也依赖 `cap_scale`（假设 provider 图已按 `render_scale` 缩小）。若用旧 `notifyFramePending` 坏版 Java + opt `.so`，图片尺寸对不上或干脆没图。

实测核对出的 APK 内 `lib/arm64-v8a/libnsh.so` SHA-256 前 12 位对照表（用 Python `zipfile` 可直接查）：

| APK 路径 | `.so` sha256[:12] | 身份 | Java / dex 内容 | 能否用于 120Hz 验收 |
|---|---|---|---|---|
| `.perf/real-base.apk` | `b3437d124635` | **BASE `.so`**（纯 HEAD，与当前 Rust diff 不配对） | 纯 HEAD Java + `AppActivity` 加了 `perfSeedUrl` hook | ✅ 可作基线对照 |
| `.perf/real-opt.apk` | `e29e872b1ba5` | **OPT `.so`**（工作区 `encode.rs` + `shader.rs` 构建产物，同 `apps/nsh-shell/.nsh/rust-describe/android-release/lib/arm64-v8a/libnsh.so`） | **坏版** `notifyFramePending` Java + `perfSeedUrl` hook | ❌ 玻璃坏，仅可当重注 dex 的底包 |
| `.perf/diag-opt.apk` | `e29e872b1ba5` | OPT `.so` | `.perf/diag-java-opt`（`FrameCommitCallback` 好版 `Pictures.java`，含临时 `nsh-pic-diag` 日志，`Box.java:298` 也有 1 行临时日志）+ `perfSeedUrl` hook | ⚠️ 玻璃正常，可作临时对照，正式验收前建议去日志重打 |
| `.perf/diag-bd.apk`（当前在手机上） | `b3437d124635` | BASE `.so` | HEAD Java + `Backdrop.java` 插了 `nsh-bd-diag` 统计日志 + `perfSeedUrl` hook | 仅诊断用 |
| `dist/android-perf/Rein.apk` | `e29e872b1ba5` | OPT `.so` | **坏版 Java，包名 `com.gozaoo.rein.v3`** | ❌ **禁止交付，必须重出** |
| `dist/android-perf-id/Rein.apk` | `e29e872b1ba5` | OPT `.so` | **坏版 Java，包名 `.perf`** | ❌ **禁止直接交付** |
| `.perf/opt-final.apk` / `.perf/ab-clean-opt.apk` | `26211fe94929` | 更早一版 `.so`（不含最新协议或不同构建） | 旧 | ❌ 别混用 |

**怎么构建新的 OPT `.so`**：
`node scripts/build-android-apk.mjs --id com.gozaoo.rein.v3.perf --out dist/android-perf-id` 会调 `nsh package --target android --id ...`（自动编译 Rust `.so`）并重编 vendor Java dex 注入。注意确认 `nsh.exe` 在 PATH 中、`secrets/android/keystore.properties` 存在（本机已验证可用，正式签名 V3 正常）。
Rust 构建目录有两份：`.nsh/rust`（12-14 的旧 so）和 `.nsh/rust-describe`（12-29 15:33 构建出的 OPT `.so`，即 `e29e872b1ba5` 的来源）。重编 Rust 后务必用 Python `zipfile` 核对新 APK 里的 `.so` 哈希确实变了，避免拿到缓存旧库。

### 4.3 只改 Java、不重编 `.so` 的快速重打包方法
只要不动 `encode.rs` / `Mounter.java` 协议字段，重注 dex 只需几秒：
```bash
node - <<'EOF'
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const cwd = process.cwd();
const props = {};
for (const line of fs.readFileSync("secrets/android/keystore.properties", "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0) props[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
const { compileAndInjectAndroidRuntime } = await import(pathToFileURL(cwd + "/scripts/android-runtime-dex.mjs").href);
const out = path.join(cwd, ".perf/diag-opt2.apk");
fs.copyFileSync(path.join(cwd, ".perf/real-opt.apk"), out); // 底包带 OPT .so 与 seed hook
compileAndInjectAndroidRuntime({
  apkPath: out,
  javaDir: path.join(cwd, ".perf/diag-java-opt2"), // 先 cp -r .perf/diag-java-opt .perf/diag-java-opt2 并去掉临时日志
  root: cwd,
  props,
});
console.log("OK", out);
EOF
```
> javac 在中文 Windows 下报错输出是 GBK，终端里可能显示乱码，看行号和错误位置即可。务必构建成功（`set -e`）后再执行 `adb install`，避免装到上一次的旧包（前序踩过一次 javac 失败但脚本没 `set -e`，结果把旧 APK 装上了）。

---

## 5. Seed 注入（改画质档位 / 数据规模）与采样脚本用法

### 5.1 `perfSeedUrl` 注入原理
- `.perf/real-base.apk`、`.perf/real-opt.apk`、`.perf/diag-opt.apk` 的 `AppActivity` 都带私有 hook：启动时读 `--es perfSeedUrl <url>`，HTTP 拉取 JSON 写入应用私有存储，写盘后自杀退出；之后再用 `monkey` 冷启动即生效。
- 画质档位存储 key：`rein.glass.v1`，值为 `{"quality":"low"|"medium"|"high", ...}`（`makeStorageJson(tier, divisor, count)` 已封装，`divisor=4` 即「4×」；今天页面会显示「本地时区 · 23 项」说明 207 条数据已注入成功）。
- `.perf/seed-harness.mjs` 导出 `adb(args)` 和 `makeStorageJson(quality, divisor, count)`。**注意 `adb()` 默认 `maxBuffer` 约 1MB，抓 logcat 全量会 `ENOBUFS`，必须加 `-s <tag>:V` 过滤**。

标准 seed 流程（`probe-120.mjs` 内的 `seed()` 已自动化）：
1. 本地起 `127.0.0.1:18991` HTTP server 返回 `makeStorageJson(tier, 4, 207)`；
2. `adb reverse tcp:18991 tcp:18991`；
3. `am force-stop com.gozaoo.rein.v3.perf`；
4. `am start -n com.gozaoo.rein.v3.perf/com.longbridge.nsh.AppActivity --es perfSeedUrl http://127.0.0.1:18991/storage.json`；
5. 等 ~3.5s（App 写盘自杀）→ 关 server → `am force-stop` → `monkey -p com.gozaoo.rein.v3.perf -c android.intent.category.LAUNCHER 1` 冷启动。
6. 脚本结束清理 `adb reverse --remove tcp:18991`。

### 5.2 ⚠️ `.perf/ui.mjs` 硬编码正式包名陷阱（安全红线）
- `.perf/ui.mjs` 里写着 `export const PKG = "com.gozaoo.rein.v3"`，**不认 `process.env.REIN_PKG`**！
- 所以**严禁在真机脚本里调用**：`ui.resetGfx()`、`ui.fresh()`、`ui.forceStop()`、`ui.startApp()`、`ui.collectGfx()`（它们会杀掉或清空正式包！）。
- 只可以安全调用：`ui.tap(x,y)`、`ui.swipe(...)`、`ui.shot(name)`（截图存到 `.perf/shots/`）、`ui.dumpUi()`、`ui.parseNodes()`。
- `gfxinfo reset`、`am force-stop`、`monkey` 一律像 `probe-120.mjs` 那样显式写死 `com.gozaoo.rein.v3.perf`。

### 5.3 当前主用采样脚本：`.perf/probe-120.mjs`
- 已修好「子进程提前 close 导致 `await new Promise(r => p.on("close", r))` 永不 resolve / unsettled top-level await」的 bug。
- 工作方式：对 `JOBS_JSON` 中每个 `{tag, apk, tier, divisor?, scenes[], shots?}`：装包 → seed → 冷启动 → 导航到场景（`agenda-day`、`agenda-week`、`fitness`）→ 在**单个 `adb shell` 内循环**连续发 `input swipe 610 1900 610 800 200` / 反向 swipe（避免串行 `adb shell input swipe` 每次 ~100ms 间隔造成停手空档、LTPO 在 60/120Hz 间来回跳）。
- 预热 2.5s 后 `dumpsys gfxinfo com.gozaoo.rein.v3.perf reset`，随后 6s 内每 1.5s 采一次 `renderRate`（全程应 `120.00`），最后解析 `dumpsys gfxinfo ... framestats`（按 `IntendedVsync` 去重），算 `fps`、`dp120Pct`、`dp60Pct`、`dpOver21Pct`、`dpP50/P90`、`ivP50`、`uiP50/P90`、`rtDrawP50`、`rtP50`、`gpuP50`，并截图（`.perf/shots/probe-<tag>-<tier>-<scene>.png`），结果累积写入 `.perf/probe-120.json`。
- 运行示例：
  ```bash
  JOBS_JSON='[
    {"tag":"base","apk":".perf/real-base.apk","tier":"high","scenes":["agenda-day","agenda-week","fitness"]},
    {"tag":"opt","apk":".perf/diag-opt2.apk","tier":"high","scenes":["agenda-day","agenda-week","fitness"]}
  ]' node .perf/probe-120.mjs
  ```
  （`apk: null` 表示不重装，沿用当前已装的 `.perf` 包。）

---

## 6. 最新真机实测数据与 trace 证据（核心交接内容）

### 6.1 `probe-120.mjs` 同条件实测（滑动全程 `renderRate=120.00 Hz`）
| 版本 | 场景 | 上屏 fps | `dpP50` (ms) | `dp120Pct` | `uiP50` (ms)¹ | `rtDrawP50` (ms) | `rtP50` (ms) | `gpuP50` (ms) |
|---|---|---|---|---|---|---|---|---|
| base low | agenda-day | **25.3** | 41.77 | 0% | 5.38 | 16.63 | 36.95 | 16.6 |
| base high | agenda-day | **9.9** | 100.24 | 0% | 81.74 | 18.07 | 27.89 | 7.94 |
| base high | agenda-week | **12.6** | 75.18 | 0% | 65.03 | 13.42 | 19.4 | 6.16 |
| base high | fitness | **16.7** | 58.47 | 0% | 50.5 | 9.23 | 14.73 | 5.98 |
| optfix (`diag-opt.apk`) high | agenda-day | **~13.7** | 段落间隔 25–35ms | 极低 | **7.39**（虚低，见下） | 16.9 | 38.0 | 16.8 |

> 注：`probe-120.mjs` 的指标定义：
> - `rtDrawP50 = IssueDrawCommandsStart - SyncStart`（RT 从 sync 开始到发出绘制命令，包含 `syncFrameState`/`prepareTree`）；
> - `rtP50 = SwapBuffers - SyncStart`；
> - `gpuP50 = GpuCompleted - SwapBuffers`；
> - `uiP50 = SyncQueued - Vsync`。
> - `dp*` 是相邻帧 `DisplayPresentTime`（实际上屏时间）差分，**最可信的上屏流畅度指标**。

### 6.2 已证实的核心结论：修好 provider 后，瓶颈不在 UI 录制，而在 RenderThread 与基础模糊层
`optfix` 把高档 `agenda-day` 的 `uiP50` 从 81.7ms 压到 7.39ms，但 `rtP50` 仍 **38ms**、上屏 `fps` 只有 **~13.7**。
更震惊也更关键的发现：**连「低档 low」（没有任何玻璃折射 shader、不挂 provider）在真机上都只有 25fps，`rtDrawP50=16.6ms`、`rtP50=37ms`、`gpuP50=16.6ms`**。这说明 **Rein 主窗口本身的基础渲染负载（不是液态玻璃折射 shader）就已经吃光了 RenderThread 和 GPU 预算**。

### 6.3 纯文本 atrace 分析（文件：`.perf/rtlow.trace` 低档 50MB、`.perf/rt2.trace` 高档 40MB）
抓取方法（**不要加 `-z`**，`-z` 是 `TRACE:\n` 头 + 非标准拼接 gzip，Python `gzip.decompress` 会报错；直接不加 `-z` 拉纯文本最省事）：
```bash
export MSYS_NO_PATHCONV=1
ADB="$LOCALAPPDATA/Android/Sdk/platform-tools/adb.exe"
S=f924524f
"$ADB" -s $S shell "atrace -b 32768 gfx view sched -o /data/local/tmp/t.trace & PID=\$!; sleep 0.5; for i in 1 2 3 4 5 6 7 8 9 10; do input swipe 610 1900 610 800 200; input swipe 610 800 610 1900 200; done; wait \$PID"
"$ADB" -s $S pull /data/local/tmp/t.trace .perf/t.trace
```

**低档（无任何离屏 provider、无折射 shader，`pid=15708`）trace 结果**（每帧平均）：
- UI 线程 `traversal`：**total 41.88ms**，其中子 span `draw-VRI[AppActivity]`（即 `syncAndDrawFrame`）avg **38.48ms**，里面 `postAndWait` **self 38.41ms**——**UI 线程每帧阻塞 38ms 等 RenderThread 画完**！
  - ⚠️ **framestats 口径陷阱**：`uiP50` 用的 `SyncQueued - Vsync` 只统计到「把帧交给 RenderThread」为止，**不含 UI 线程在 `syncAndDrawFrame` → `postAndWait` 里被 RT 反压阻塞的 38ms**。所以以后看 UI 线程是否被拖死，要看 atrace 的 `traversal`/`postAndWait` 或 framestats 的 `FrameCompleted`（`FrameCompleted - Vsync` / `IntendedVsync`），不要只看 `SyncQueued - Vsync`。
- RenderThread：
  - `prepareTree`：**self 独占 14.79ms/帧（n=82），没有任何子 span**（纯 C++ 内部耗时，未拆子 trace 点）；
  - `Drawing 0.00 0.00 1220.00 2712.00`：**28.98ms/帧** = `renderFrame` **19.42ms** + `flush commands` **8.52ms** + `eglSwapBuffersWithDamageKHR` 0.87ms；
  - `renderFrameImpl`：4.03ms；
  - 每帧 `FillRectOp` 约 **1397 次**（82 帧共 114,580 次），`selfTotal` 606ms；
  - `drawLayer [nsh-backdrop] 1220.0 x 162.0` 与 `1220.0 x 276.0` 反复出现，4 个尺寸记录合计每帧约 **8 次 drawLayer**（注意：10 个 backdrop 层为何 trace 里只对应 8 次 drawLayer，值得查清）。

**高档（带两个离屏 provider 的 `diag-opt`，`pid=6658`）trace 结果**：
- RenderThread 共执行 **196 次 `syncFrameState` / `prepareTree`**，但只有 **81 次**画了主窗口 `1220×2712`，另外 **114 次**是在画两个离屏 `HardwareRenderer` 小窗（`Drawing ... 305.00 186.00` 和 `305.00 64.00`）：
  - 每次主窗 draw：`prepareTree` p50 10.25ms（avg 9.64ms，self 无子 span）、主窗 `Drawing 1220×2712` avg 17.75ms（`renderFrame` 4.57ms + `flush commands` 2.37ms 等子项，另有未打点的 C++ 自耗时）；
  - 每次离屏 draw：除了画 305×186（avg 7ms）/ 305×64（avg 6ms）本身，**每次也要做一次 `syncFrameState`/`prepareTree`（avg 9.64ms）**；
  - 两个 provider 的离屏小窗也在**同一个 RenderThread** 上跑，和主窗口争抢同一个 RT 队列。
- GPU 侧：`GPU completion` 线程每帧等 GPU 完成平均 **14.3ms**，也超 8.33ms 预算。

### 6.4 低档下屏幕上的 10 层模糊 `Backdrop`（`.perf/diag-bd.apk` 刚测出的 logcat）
`bdDiag` 日志（过滤 tag `nsh-bd-diag`）显示低档日程页挂着 **10 个 `Backdrop`**：
```
attached=10 groups=
  [1220x162 : blurPx=2.82] [1220x162 : 4.26] [1220x162 : 5.28] [1220x162 : 5.88] [1220x162 : 6.09]   ← 顶部 5 片（54dp 高）
  [1220x276 : blurPx=2.82] [1220x276 : 4.26] [1220x276 : 5.28] [1220x276 : 5.88] [1220x276 : 6.09]   ← 底部 5 片（92dp 高）
lastRecMs = 1.85 ~ 6.64 ms（单次录制耗时）
```
来源：
- 顶部：`NarrowTopEdge` / `PageShell.tsx` 里的 `GradualBlur`（`divCount=5`，5 层 `backdropFilter: blur` + `maskImage` 叠出渐进模糊，物理尺寸 `1220×162`）。
- 底部：`apps/nsh-shell/src/shell/mobile/MobileScrollEdges.tsx` 的 `MobileBottomEdge`（里面还有一层 `IosScrollEdgeEffect`，外加 `GradualBlur position="bottom" divCount={5}`，92dp → `1220×276`）。
- Java 机制：`Decor.java` 对带 `backdropFilter` 的 `Box` 调用 `backdrop.setBlur(px)`（`Backdrop.java`），每个 `Backdrop` 有独立 `RenderNode` 并设 `node.setRenderEffect(RenderEffect.createBlurEffect(radius, ...))`，在 `onPreDraw` 录制背景。
  - 工作区的 `SharedSlice` 优化**只减少了 UI 线程 `onPreDraw` 里重复录制窗口背景的次数**（让 5 片共享同一个背景 `RenderNode`），**但 5 个模糊 `node` 依然是 5 个独立的 HWUI 离屏 layer + 5 次 blur `RenderEffect`**！上/下两组共 **10 层全宽离屏模糊 pass** 在 RenderThread / GPU 上照跑不误。
  - 每次 `blurPx` 都 < 6.1px，5 片模糊半径非常接近（2.82 / 4.26 / 5.28 / 5.88 / 6.09），却靠 5 次全宽 `RenderEffect` 模糊叠 mask 实现。

---

## 7. 给下一位开发者的根因假设与建议排查顺序（按性价比排序）

> 硬约束提醒：优化必须「同效果」，不能改模糊半径、遮罩参数或降档。下面很多手段是「数学等价 / 管线等价」的，动手前先想清楚视觉输出是否逐像素近似不变，并截图对比。

### 优先级 1：先把「10 层 `GradualBlur` + 背景重录」的贡献占比定量拆开（半小时可出结论）
- 做一个**仅诊断用**的临时包（在 `.perf` 包上改，不进交付）：在运行时或临时代码里分别测试：
  - A：只关掉顶部 5 层 `NarrowTopEdge` 的 `GradualBlur`（保留 `IosScrollEdgeEffect` 渐变底色）→ 跑 `probe-120` 或抓 `rtlow` 同款 atrace；
  - B：只关掉底部 5 层 `GradualBlur`；
  - C：A+B 都关掉。
- 看 `prepareTree` self（14.8ms）、`renderFrame`（19.4ms）、`drawLayer [nsh-backdrop]` 次数、`gpuP50`（16.6ms）各掉多少。这一步能立刻回答：**14.8ms 的 `prepareTree` 是不是主要耗在 blur `RenderEffect` 层的 tree 准备 / layer 处理上**，还是耗在 1397 个 `FillRectOp` 对应的数千个 `RenderNode` 遍历上。

### 优先级 2：针对「同几何 5 层渐进模糊」做 GPU/数学等价合并（若证实占比大）
- 现状：同一 `1220×162` 背景被 5 个 `RenderNode` 各自模糊一遍（5 个不同 sigma 的 blur pass + 5 次全宽 layer 合成），每个只按 mask alpha 贡献一部分。
- 等价思路（需先验证视觉一致）：
  - **同一背景只光栅化/采样一次**：在自定义 `RuntimeShader`（AGSL）里对一个已模糊的输入纹理或单次采样做与 5 段 mask 对应的加权混合；或者
  - 研究 HWUI `RenderEffect` 链：`RenderEffect.createBlurEffect` 之外能否用单个自定义 shader 一次模糊（多 tap 采样，taps 数对齐等效 sigma）按 mask 输出，替代 5 个独立离屏 layer（消掉 5 个 `drawLayer` 与 4 次重复模糊）。
  - 注意：`Decor.java:165` 有 `drawnWithoutNode` / `onlyBackdrop()` 特殊分支，改 `Backdrop` 绘制方式时先看懂 `Decor.draw` 怎么调用 `Backdrop.draw(canvas)`（`Backdrop.java` 里 `node` 是作为 layer 画进 canvas 的）。

### 优先级 3：拆解 `prepareTree` 14.8ms（self，无子 span）与 1397 个 `FillRectOp` 的来源
- `prepareTree` 无子 span 说明耗时在 C++ `TreeInfo::prepareTree` 遍历 `RenderNode` 树内部（节点数量、`RenderNode` 属性同步、layer/`RenderEffect` 准备、或等锁）。
- 排查点：
  1. 日程页（`agenda-day`，207 条 seed）DOM/View 树有多少个 `View`/`RenderNode`？（可以用 `dumpsys activity top` 或 uiautomator dump 数节点，或在诊断包 Java 里遍历 `root.getChildCount()` 递归统计 View 总数与 `Box` 数）。1397 次 `FillRectOp` 说明屏幕内外（未裁剪掉的）矩形绘制极多——检查 RecyclerView/列表是否没有复用/裁剪，或者日程时间轴每格由大量独立 `Box` 拼成且都设了背景/圆角。
  2. `Backdrop.java` 的 `onPreDraw` 在 UI 线程对 `node`（及其 `SharedSlice.node`）调 `beginRecording` 时，是否与 RenderThread 的 `prepareTree` 争用 `RenderNode` 锁？（低档 trace 里 `lastRecMs` 高达 1.8–6.6ms，而 `prepareTree` 同时段 14.8ms。可在诊断包里临时打印 `prepareTree` 前后时间或换 systrace `hwui`/`bionic`/`binder` tag 看锁等待：`atrace -b 32768 gfx view sched binder_driver`）。
  3. 主窗口 RenderNode 树里是否因为 `Shader` / `TextureView`（每个 `<Shader>` 是一个 `TextureView`，见 `Box.windowShader` `addView(t, 0)`）或 `RenderEffect` 导致 `prepareTree` 需要同步大量 `Surface`/`SurfaceTexture` 状态。高档时 14 个 `SurfaceTexture` 图层也会加重 SurfaceFlinger / GPU 合成负担。

### 优先级 4：两个离屏 provider 的 RenderThread 开销治理（针对高档，在解决主窗口低档瓶颈之后）
- 现状：修好后的 `FrameCommitCallback` 方案每次 provider `syncAndDraw()` 都触发一次完整 `syncFrameState` + `prepareTree`（~10ms self）+ 画离屏小窗，两个 provider 每帧合计给 RT 多加约 20ms 的 sync/prepareTree + 12ms 的 draw。
- 可探索方向：
  1. **两个 provider 合并为一个共享 `HardwareRenderer` 上下文**：同一个 `HardwareRenderer` 实例复用录制（上下两块区域录进同一个宽 1220、高 ~440 的 `RenderNode`，或上下分开但共用一次 `syncAndDraw`），让 RT 只做 1 次 `syncFrameState`/`prepareTree` 而不是 2 次；注意两个 provider 区域不重叠，consumer 的 UV 映射在 `GlassCaptureProvider.tsx` / `shader.rs` 同步调整（改动面较大，先看收益）。
  2. **脏标记跳过无变化帧的 `syncAndDraw`**：`Box.picture()` 里只要调用就触发 provider 重拍吗？`provider` 内容只取决于背后的滚动内容，滚动时每帧确实变，但 `syncAndDraw()` 前 `node.beginRecording` 录制 `drawBehind` 本身在 UI 线程也走了一遍 `Backdrop.behind` 遍历（`Pictures.drawBehind` → `Backdrop.behind(canvas, chain, 0)`）。检查 provider 的 `drawBehind` 是否也受益于 `SharedSlice`（很可能没有——`Pictures.drawBehind` 直接调 `Backdrop.behind`，没走 `SharedSlice`！每帧在离屏 canvas 上又完整录了一遍窗口背景，录出的 RenderNode 树让 RT `prepareTree` 再做一次全树同步！）——**这一条非常可疑**：离屏 provider 的 `RenderNode` 树里录入了大量与主窗口相似/重复的子绘制或子 `RenderNode` 引用，导致离屏 `prepareTree` 也要花 ~10ms。可查 `Backdrop.behind` 是否递归调用子 View 的 `draw` 或 `RenderNode`。
  3. `view.set_input` 无条件 `self.dirty = true`（`nsh-engine/src/shader.rs` ~1198）：`shader.rs` 已经用 `hash` 去重（`*told == hash` 就 `continue`），这点已防住无变化重复上传；但 provider 每变一次，所有 `served` consumer 都 `dirty=true` 重跑 wgpu pass（窄屏 `blurPass=false` → 每个 consumer 用自己的 `kimiTaps(divisor)` 采样模糊，而不是吃已模糊纹理），叠在 GPU 上。查 `glassRuntime.ts:390` 附近 `blurPass` 与 `taps` 的关系（不要改模糊半径与 taps 画质参数，只查是否有重复 pass 或无效全屏绘制）。

### 优先级 5：其他非玻璃固定开销
- `Box.windowShader`：每个 `<Shader>` 用 `TextureView`（独立 `SurfaceTexture` 图层，Android 合成时不能走普通硬件层批量合成，且强制额外 vsync/SF 合成开销）。非填充角色的 shader 也各自有 `ShaderView` 渲染 pass。高档 14 个 `SurfaceTexture` 图层值得用 `adb shell dumpsys SurfaceFlinger --list` 看看合成层级。

---

## 8. 交付前必做清单（达标后收尾）

1. **合入干净的 `Pictures.java`**：
   - 把 `.perf/diag-java-opt/Pictures.java` 的 `FrameRenderRequest` + `setFrameCommitCallback` 异步链路移植到工作区 `apps/nsh-shell/vendor/nsh-platform-android/java/com/longbridge/nsh/Pictures.java`；
   - 去掉全部 `nsh-pic-diag` 临时日志与 `logCount`，去掉 `OnImageAvailableListener` 残留字段/import，去掉 `Box.java` 里临时加的 `nsh-pic-diag` 日志（工作区 `Box.java` 目前没那行日志，同步时注意别把诊断目录的脏代码带回来）；
   - 检查 `release()` 正确停止 `callbackThread`（`quitSafely`）、清空 ByteBuffer 池、释放 `ImageReader` 和 `HardwareRenderer`；处理 `maxImages` 与回调并发安全。
   - 若工作区其它 Java 文件与 `.perf/diag-java-opt` 有差异，以工作区为准，只取 `Pictures.java` 的有效实现。
2. **重建两份 APK（用干净工作区 Java）**：
   - 正式包 `com.gozaoo.rein.v3` → `dist/android-perf/Rein.apk`（用 `node scripts/build-android-apk.mjs --out dist/android-perf`，**不带** `perfSeedUrl`，**不装到真机**）。
   - 干净验收包 `com.gozaoo.rein.v3.perf` → `dist/android-perf-id/Rein.apk`（`node scripts/build-android-apk.mjs --id com.gozaoo.rein.v3.perf --out dist/android-perf-id`）。注意：不带 hook 的干净 `.perf` 包就不能用 `perfSeedUrl` 灌数据了——**测干净包前先用带 hook 的临时包 seed 好数据（同包名 `.perf` 数据目录共享），再覆盖安装干净包验收**（覆盖安装不清数据）。
3. **更新 `docs/performance.md` §18**：
   - 当前 §18 标题还是「共享采图非阻塞化与缩尺拍图（模拟器 60 Hz 验证 · 真机 120 Hz 待复测）」，正文把非阻塞方案写成了 `notifyFramePending` / `ImageReader` —— **必须改写为真机验证过的 `FrameRenderRequest.setFrameCommitCallback` 方案，写清 `notifyFramePending` 在独立 `RenderNode` 上不产帧的根因**；
   - 追加真实真机 120Hz 验收数据（交错 A/B 多轮、记录滑动中 `renderRate` 与 `DisplayPresentTime` 指标）与残留边界。
4. **跑回归测试**：
   - `node --test apps/nsh-shell/tests/*.mjs`（含新增的 `android-runtime-dex.test.mjs`）
   - 在 `apps/nsh-shell` 下跑 `tsc --noEmit`（先确认项目原有的 typecheck 脚本命令）。
5. **清理真机临时痕迹**（只动 `.perf` 与公共 tmp，绝不碰正式包数据）：
   - `adb reverse --remove-all`（或精确 remove `tcp:18991`）
   - 删除手机 `/data/local/tmp/rt2.trace`、`/data/local/tmp/rtlow.trace`、`/data/local/tmp/t.trace` 等临时文件。
   - 确认正式包 `com.gozaoo.rein.v3` 从未被 force-stop / 清数据 / 覆盖安装。

---

## 9. 关键文件与资料索引

- 工作区源码：
  - `apps/nsh-shell/vendor/nsh-platform-android/java/com/longbridge/nsh/{Pictures,Backdrop,Box,Mounter,Decor,AppActivity}.java`
  - `apps/nsh-shell/vendor/nsh-platform-android/src/{encode,shader}.rs`（`shader.rs` 里 `provide_backdrop`、`is_capture_provider`、`is_capture_consumer`）
  - `apps/nsh-shell/vendor/nsh-engine/src/shader.rs`（`ShaderView::set_input` 约 1198 行、`render_with_refusal`）
  - `apps/nsh-shell/src/lib/glassCapture.ts`（`glassCaptureActive` 定义与原理注释）、`glassRuntime.ts`（390–410 行 `blurPass`/`sharedBackdrop`/`taps`）
  - `apps/nsh-shell/src/components/{GlassCaptureProvider,GlassSurface,GradualBlur}.tsx`、`PillTrack.tsx`、`TabBar.tsx`、`AiDock.tsx`
  - `apps/nsh-shell/src/shell/mobile/MobileScrollEdges.tsx`（`MobileBottomEdge`）、`src/shell/PageShell.tsx`（顶部 provider 与 `GradualBlur`）
  - `scripts/android-runtime-dex.mjs`、`scripts/build-android-apk.mjs`、`apps/nsh-shell/tests/android-runtime-dex.test.mjs`
- `.perf` 目录（不进 git，本机保留）：
  - 可用采样脚本：`.perf/probe-120.mjs`（结果 `.perf/probe-120.json`）
  - seed 工具：`.perf/seed-harness.mjs`；安全 UI 工具（注意 §5.2 红线）：`.perf/ui.mjs`；framestats 解析：`.perf/measure.mjs`
  - 好版异步 `Pictures.java`：`.perf/diag-java-opt/Pictures.java`；对应 APK：`.perf/diag-opt.apk`
  - 基线对照包：`.perf/real-base.apk`（HEAD `.so` + HEAD Java + seed hook）；坏版 opt 底包：`.perf/real-opt.apk`（OPT `.so` + 坏 Java + seed hook）
  - 最新 trace：`.perf/rtlow.trace`（低档 1220×2712，pid 15708）、`.perf/rt2.trace`（高档含离屏 provider，pid 6658）；旧压缩 trace `.perf/rt.trace` 可忽略
  - 玻璃恢复截图：`.perf/shots/diag-async-test.png`、`.perf/diag-crop-bottom.png`；本轮基线截图：`.perf/shots/probe-base-*.png`
  - 旧脚本 `.perf/real-ab.mjs` 第一轮结果 `.perf/real-ab-results.json` **数据无效**（串行 `input swipe` 间隔导致 60/120Hz 来回跳、`activeFps()` 正则失配、外观页未导航到），不要引用它的数字。

---

## 10. 一句话给接手者

玻璃丢失的根因和修法已经确定（换 `FrameRenderRequest` + `setFrameCommitCallback`，别用 `notifyFramePending`），但**真机 120fps 的真正拦路虎是主窗口本身：即使关掉所有玻璃折射（低档），顶部+底部 10 层全宽 `GradualBlur` 模糊层与近 1400 个矩形绘制也让 RenderThread 一帧跑 ~30ms（`prepareTree` self 14.8ms + `renderFrame` 19.4ms）、UI 在 `postAndWait` 里等 RT 38ms**。先用 A/B 隐藏实验拆出这 10 层模糊与 `prepareTree` 各自的占比，再做同效果的等价合并（而不是降模糊半径或砍画质）。
