# 跑步系统专业能力计划书

- 日期：2026-12-16
- 基线：`a4b0895`（当前工作区含抽屉吸附、自动暂停持久化、Windows 粗定位精度门修复）
- 目标：先把安卓平台的跑步记录做成**后台可靠、数据完整、可恢复**的专业能力，再在其上扩展高精度传感器能力、节拍器、语音提醒、循环训练与计算小工具。
- 原则：不造假数据；无传感器/无 GPS/无心率时如实显示缺失；所有派生指标口径集中在引擎与纯函数模块，UI 只展示。

## 0. 已确认的产品决策（2026-12-16）

1. 高精度传感器能力落地 1–5，全部使用手机自带传感器；**先不做其他外接设备**，力量训练计次/节奏也先不做：
   - 独立步频与节拍闭环
   - 步幅估计与室内/跑步机距离
   - 基于 IMU 的自动暂停与自动开始/恢复（**只对用户主动点击“开始跑步”之后的会话生效；手动暂停不被传感器自动恢复**）
   - GPS + IMU 融合
   - 跑姿/疲劳代理指标
2. 手机放置位置（手持 / 口袋 / 腰包）**完全自动识别**，不要求用户先手动选择；识别不稳定时降级并标注置信度，不硬算。
3. **不保留原始传感器数据**：原始采样只在 native 内存窗口里消费，持久化的只有派生指标、置信度与识别出的放置类别。
4. 性能优先，不把耗电当作否决条件；但每个后台/持续采样功能开关下必须有明确提示（后台定位/传感器/音频、常驻通知、权限与耗电说明）。
5. 入口与页面：
   - 跑步页右上角增加设置按钮，打开**跑步页专属配置**；配置内可打开：节拍器、语音音频提醒、组间/热身循环器、轨迹工具。
   - 运动主页下方增加**纯计算类小工具看板**。
6. Android 优先，跑步能力完整性与后台行为放在第一位。

---

## 1. 现状与核心缺口

### 1.1 已有能力

- `crates/run-engine`：GPS 精度/跳变/断档/自动暂停/配速/分段/爬升/ACSM 热量。
- `apps/nsh-shell/ext/rein-run`：轨迹 JSONL 增量落盘、摘要、崩溃恢复、`active_run.json`。
- Android：`RunLocationService` 前台服务 + `LocationManager`，JNI `nativeOnFix` 推入 `FixQueue`；APK 已能打包。
- Windows：WinRT `Geolocator`，桌面粗定位按平台放宽精度门。
- 壳侧：`RunPage`、`RunDrawer`、地图、心率卡、结算与保存；`RunTracker` 通过 `__REIN_RUN__` 暴露给 TSX。

### 1.2 必须解决的缺口

1. **引擎消费 fix 依赖 JS 1 秒 tick**  
   当前 Android 服务只把 fix 推入 `FixQueue`；真正 `poll()` 并喂给引擎的是 `App.tickRun()` 里的 `setInterval`。  
   后果：锁屏/切后台/WebView 定时器被节流时，fix 堆积不入引擎、不落盘；进程被杀时队列里的点直接丢失。

2. **心率采样依赖 JS 轮询**  
   `pollHeartRate()` 挂在 `tickRun` 上；后台 JS 停摆时 BLE 样本不进记录、不落盘，结算缺心率。

3. **传感器采集尚未接入**  
   当前没有 Android `SensorManager` 采集；必须放进同一个前台服务/native worker，不能在 JS 侧采。

4. **前台服务生命周期与恢复不够硬**
   - 服务被系统回收后不会自动恢复正在进行的跑步（当前 `START_NOT_STICKY`）。
   - 进程重启后的 `recover` 依赖用户再次打开跑步页触发。
   - JSONL 尾行在异常断电时可能半行，恢复时需容忍/截断。
   - finish/cancel 停服务已有实现，但仍需真机验证服务/通知/wakelock 释放。

5. **后台提示音/节拍/语音不能依赖 JS 定时器**  
   WebView 的 `setInterval` 在后台会被节流，既不能保证节拍精度，也不能保证间歇切换/语音提醒准时。

6. **缺少后台可观测性**  
   没有“后台运行中”心跳/日志/诊断入口。

---

## 2. 第一优先：安卓后台行为完整

### 2.1 Android 后台定位与传感器研究结论

已核对 Android 官方文档与当前工程代码，关键结论如下：

1. **定位：前台服务（location 类型）就是合法后台路径**  
   Android 官方把“应用正在运行前台服务”视为 foreground location；只要声明了 `foregroundServiceType="location"` 且在 App 可见时由用户点击开始，系统会显示常驻通知，应用退到后台或锁屏后仍保留定位访问。  
   - 因此跑步记录不需要依赖 `ACCESS_BACKGROUND_LOCATION` 才能后台取点；但必须保证 `nsh.json` 的 `<service>` 声明和打包 APK 的 manifest 一致。
   - 服务启动必须发生在用户可见的前台（Android 12+ 限制后台启动 FGS）；开始跑步按钮正好满足。
   - `foregroundServiceType` 与权限要在 Android 14+ 对齐（`FOREGROUND_SERVICE_LOCATION` 等）。

2. **传感器：后台必须挂在前台服务上**  
   Android 9（API 28）及以上，应用在后台时连续型传感器（加速度计、陀螺仪）和 on-change/one-shot 传感器不会收到事件；官方建议在**前台或前台服务中**采集。  
   - 我们的 IMU 采集必须注册在前台服务/native 层，而不是依赖 WebView JS。
   - 停止记录时必须 `unregisterListener`，避免服务结束后继续占用传感器。

3. **采样率与权限**  
   `SensorManager.registerListener()` 在未声明 `HIGH_SAMPLING_RATE_SENSORS` 时最高可用到 200 Hz；`SensorDirectChannel` 的 `RATE_NORMAL` 约 50 Hz。  
   - 我们目标使用 50 Hz 默认、必要时 100 Hz，均低于 200 Hz，不需要额外的高采样率传感器权限。
   - 需要用到计步器/活动识别时才单独评估 `ACTIVITY_RECOGNITION`；能用线性加速度/旋转矢量推导就不额外申请。

4. **BLE 心率与音频**  
   - BLE 回调在 native 层，但当前样本由 JS `pollHeartRate()` 拉取；需要改成 native worker/缓冲记录，后台才不会丢样。
   - 后台节拍器/语音若使用前台服务 `mediaPlayback` 类型，Android 14+ 需要对应的 `FOREGROUND_SERVICE_MEDIA_PLAYBACK` 权限与 manifest 类型声明；当前 `nsh.json` 未包含该权限，实施音频后台能力时要补齐并在打包 APK 验收。
   - 音频焦点、蓝牙耳机路由、静音/震动降级要有明确策略。

5. **当前工程的直接改造点**
   - `RunLocationService` 目前 `START_NOT_STICKY`、只把定位回调推进队列，没有消费 fix。
   - 当前没有 `SensorManager` 代码；需要在 Java/Kotlin 侧加传感器采集并 JNI 批量推给 Rust。
   - `RunTracker.poll()` 目前由 JS 驱动；需要改为 native worker 独立驱动。

### 2.2 目标形态

**native 层的运行 worker 是唯一真源；JS 只是控制面与显示面。**

```text
Android LocationManager / SensorManager / BLE 心率
        │ 回调（不依赖 JS 存活）
        ▼
RunLocationService（前台服务 + WakeLock + 常驻通知）
        │ JNI 推入定位/传感器/心率队列（批量、低开销）
        ▼
rein-run Native Run Worker（独立线程）
        ├─ 消费定位 fix → RunEngine（距离/配速/自动暂停/断档）
        ├─ 消费 IMU 窗口 → 步频/步幅/放置识别/跑姿/运动状态
        ├─ 消费心率样本 → 心率记录与有氧效率
        ├─ 运动状态与 GPS 融合 → 自动暂停/自动恢复
        ├─ 追加轨迹 JSONL（逐行 flush）与摘要派生字段
        ├─ 更新 live 快照供 JS/通知读取
        └─ 触发后台提示音/节拍/语音
        ▲
        │ 命令（start/pause/resume/finish/cancel）与只读快照
        │
App / TSX（前台时渲染；后台时完全不参与记录）
```

### 2.3 具体改造

1. **RunTracker 内部状态共享化**
   - 把 `RunTracker` 可变状态收进 `Arc<Mutex<Inner>>` 或等价结构；JS 方法只做加锁命令/查询。
   - 启动时创建 native worker 线程（或由前台服务持有），按固定间隔执行：
     - 从 `FixQueue` 取出所有新 fix，依次喂给 `RunEngine`；
     - 接受的点写 `track` / `pending` / JSONL；
     - 消费 IMU 派生结果与心率样本；
     - 更新 `live_json` 快照。
   - JS 的 `poll()` 只读当前快照；`points(since)` 读已落盘的 pending。
   - 同一时间只有一个线程写轨迹文件；finish/cancel 与 worker 停止用状态机 + 锁排序，避免写半截。

2. **服务重启与进程死亡恢复**
   - 前台服务改为可恢复策略（`START_STICKY` 或等价）；`onStartCommand` 收到空 intent/重启时从 `active_run.json` + JSONL 恢复并继续记录。
   - force-stop 不强行对抗系统；下次主动打开 App 时由 `recover()` 续跑或提示恢复。
   - JSONL 追加写入后及时 flush；恢复时跳过/截断最后一行不完整 JSON。
   - 重复恢复/重复 finish 必须幂等，不允许重复点或重复结算。

3. **心率后台记录**
   - BLE 回调侧维护队列/环形缓冲；native worker 在后台线程读取并写入心率记录，时间戳与运动时间对齐。
   - 断线重连、接触不良丢样、无样本时都不得打断跑步计时。
   - TSX 前台时从 native 快照渲染心率卡与有氧效率；后台不依赖 JS。

4. **Android 前台服务与权限细节**
   - 跑步记录服务：`foregroundServiceType="location"`；通知常驻、低打扰，节流更新（如每 5s 或每公里），不要每秒刷通知。
   - 权限：`ACCESS_FINE_LOCATION` / `COARSE_LOCATION`、`FOREGROUND_SERVICE`、`FOREGROUND_SERVICE_LOCATION`、`POST_NOTIFICATIONS`、`WAKE_LOCK`；音频后台再加 `FOREGROUND_SERVICE_MEDIA_PLAYBACK` 等。
   - WakeLock：记录期间持有 partial wake lock；finish/cancel/异常退出必须释放。
   - 用自家 APK（不是共享 dev host）核验 manifest 中 `<service>`、foregroundServiceType 与权限。

5. **后台音频/节拍/语音的统一底座**
   - 精确调度放在 native/系统音频层（提前调度 + 音频时间轴，不使用 JS `setInterval` 当节拍时钟）。
   - 音频焦点策略明确（与音乐 duck/pause 规则）；蓝牙耳机、静音模式、震动开关有降级行为。
   - 节拍器、间歇/热身循环器、语音提醒共用同一 `AlertScheduler`；TSX 只下发计划与开关。

### 2.4 验收标准（安卓优先）

- [ ] 真机/模拟器：开始跑步后按 Home、锁屏、切到其他 App，30–60 分钟后返回，距离/配速/轨迹/步频/心率连续，无断点丢段。
- [ ] 锁屏期间注入/移动 GPS，轨迹点数、JSONL 行数、live 距离持续增长，证明不依赖 JS 定时器。
- [ ] 锁屏期间 IMU 步频/自动暂停持续工作（前台服务内采集）。
- [ ] 后台期间系统销毁 WebView/主 Activity 但保留前台服务：记录继续；重新打开页面从快照恢复。
- [ ] 杀进程（非 force-stop）后重开 App：能从 `active_run.json` + JSONL 恢复，且不重复计距。
- [ ] force-stop 后重开：能恢复已落盘部分或明确提示，不能静默丢整场。
- [ ] finish/cancel 后：前台服务停止、通知消失、WakeLock 释放、传感器监听注销、轨迹文件完整可结算。
- [ ] 心率带连接后锁屏 10 分钟：样本数持续增长，结算摘要含完整样本；断开重连不崩、不静默清零。
- [ ] 权限拒绝/GPS 关闭/飞行模式均有用户可理解的状态文案，不崩溃、不伪造数据。
- [ ] 节拍器/间歇计时在锁屏与切后台时仍保持节奏与提示（听感无漂移）。
- [ ] 自动化：Rust 单测覆盖 worker 消费/恢复/幂等；nsh 测试覆盖命令/快照接口；Android 用 `adb emu geo fix` 与真机做可重复冒烟。

---

## 3. 页面入口与专业工具规划

### 3.1 跑步页专属配置

- 入口：跑步页右上角设置按钮（与现有地图控制并列，不挤压主数据）。
- 打开一个跑步页专属配置面板/页面，包含以下功能开关与入口：
  1. **节拍器**：开关、BPM 预设/Tap Tempo、音量/震动、与实测步频联动选项。
  2. **语音音频提醒**：配速/心率/每公里/自动暂停提醒开关与音量。
  3. **组间、热身循环器**：间歇/热身/组间休息计划与倒计时。
  4. **轨迹工具**：轨迹相关能力（GPX 导入导出、分享、历史轨迹等）。
- 每个会在后台运行或持续采样的开关下方必须放置提示：
  - 会持续使用定位/运动传感器/音频；
  - 系统会显示常驻通知；
  - 权限未授予时给出状态与跳转设置入口；
  - 关闭开关后立即停止对应采集/音频。

### 3.2 运动主页纯计算小工具看板

- 在运动主页内容区下方新增纯计算类小工具看板（卡片/横向或网格布局）。
- 首批小工具：
  - 配速/完赛时间换算（目标距离 + 目标时间 ↔ 配速）
  - 坡度 GAP 计算器
  - 最大心率/心率区间计算
  - 训练负荷/周跑量速算（若与现有数据重复则从简）
- 纯函数逻辑放 `src/lib/tools/*`，不依赖 `nsh`，node 单测覆盖。

### 3.3 工具路线图

- P1：跑步页配置面板 + 节拍器 + 语音音频提醒 + 组间/热身循环器 + 轨迹工具入口。
- P1：运动主页纯计算小工具看板。
- P1：结构化跑步课程（热身/间歇/恢复/放松，目标配速/心率/步频）。
- P2：轨迹 GPX 导入/导出与分享、手动计圈、历史详情图表。
- P2：Windows 托盘常驻与后台降级策略。

---

## 4. 高精度传感器方案（手机自带 IMU・全自动放置识别）

### 4.1 范围与前提

- 只使用手机自带传感器：加速度计（含线性加速度/重力）、陀螺仪、旋转矢量；有气压计时可选用气压计做高度辅助；不接外设。
- 原始传感器数据**不落盘、不上传**：在 native 内存环形缓冲中按窗口处理，处理完即丢弃；只保存派生指标、置信度、放置类别。
- 手机放置位置自动识别：手持 / 口袋 / 腰包（额外未知类别 fallback）；不要求用户手动选择。识别结果与置信度随窗口滑动更新，带迟滞避免抖动。

### 4.2 放置识别与算法策略

| 放置位置 | 可稳定产出 | 置信度与降级 |
|---|---|---|
| 口袋/腰包 | 步频、步幅/步长校准、垂直振幅（近似）、落地冲击、节奏稳定性 | 主要高置信场景 |
| 手持（摆臂） | 步频、节奏稳定性、与 GPS 的融合 | 中等置信；垂直/冲击默认不展示 |
| 手持（看屏/贴耳） | 信号弱，主要依靠计步器/GPS/融合回退 | 低置信；显示 `—` 或“信号弱”，不硬算 |

- 自动识别输入：线性加速度/重力方向、陀螺仪旋转周期性、步频谐波、频谱峰值与各轴能量比；口袋/腰包特征偏腿摆动，手持偏手臂/屏幕操作。
- 识别切换采用滑窗 + 迟滞（避免一秒内反复切换）；切换时保留各自步长校准参数。
- 低置信时不阻塞跑步：步频保留宽置信区间或回退到 GPS/计步器，跑姿类指标显示 `—`。

### 4.3 能力 1：独立步频与节拍闭环

- 从 IMU 提取步频：去重力 → 带通/平滑 → 峰值与过零检测 → 4–6 秒滑窗稳定输出（目标覆盖常见跑步步频 120–220 spm）。
- 无 GPS / 隧道 / 室内 / 跑步机仍可用；有 GPS 时可用瞬时速度辅助校验。
- 节拍器闭环：可设定目标步频，按实测步频纠偏：低于目标时用震动/逐渐提示；支持 160/170/180/190 spm 预设与微调。
- 输出：实时步频、本公里平均、区间分布、节拍偏差；置信度低时标注。

### 4.4 能力 2：步幅估计与室内/跑步机距离

- 自动校准：在 GPS 有效且速度稳定的路段，用 `步长 = GPS 速度 ÷ (步频 / 60)` 估计步长；按放置类别分别保存校准值，使用鲁棒中值/慢速更新。
- GPS 丢失/弱信号/室内/跑步机：用 `速度 = 步频 / 60 × 校准步长` 估算配速与距离，明确标注“估算”；未校准完成前不伪造精确距离。
- 里程和运动时长仍以引擎为统一真源；估算数据作为引擎的补充输入/摘要附加字段，不覆盖 GPS 入账点。

### 4.5 能力 3：IMU 自动暂停与自动开始/恢复

- **前置条件：只对用户点击“开始跑步”之后启动的会话生效**；未开始跑步时传感器不工作。
- 手动暂停优先级最高：用户手动暂停后，IMU 只监听不自动恢复；自动恢复只针对“IMU 自动暂停”状态。
- 进入自动暂停：IMU 检测到持续静止/无步态（融合 GPS 速度，避免 GPS 静止漂移误判）并满足持续窗口。
- 自动恢复：检测到连续规律步态/运动后延迟确认恢复（带迟滞，避免 GNSS 抖动/掏手机误触发）。
- 与 `RunEngine` 的自动暂停统一：把 IMU 运动置信度作为引擎自动暂停的辅助输入；距离/时间口径仍由引擎唯一计算，不另建一套计时。

### 4.6 能力 4：GPS + IMU 融合

- 用 IMU 步频/步长桥接短时 GPS 丢失或高楼/隧道段，标记数据来源（GPS / IMU 估算 / 融合）。
- 用 IMU 运动状态与 GPS 速度交叉校验，识别 GPS 跳点、静止漂移和异常配速。
- 平滑瞬时配速（只用于展示与语音提醒，不改变引擎入账口径）。
- 若设备有气压计：派生高度变化辅助海拔/坡度/GAP（仅保留派生值，不保留原始气压序列）。

### 4.7 能力 5：跑姿/疲劳代理指标

- 在放置置信度足够时产出：
  - 垂直振幅（vertical oscillation，近似）
  - 落地冲击峰值/冲击趋势（近似）
  - 步频稳定性、节奏正则性
  - 后程疲劳代理：步频下降、垂直振幅上升、节奏波动增大
- 明确产品口径：这些是“训练参考代理指标”，不是医疗/实验室步态分析；手持/低置信时隐藏。
- 可通过语音/界面提示趋势（如“后程步频下降”），不制造绝对评分。

### 4.8 数据与隐私

- 运行内存中只保留滑动窗口；native worker 每个窗口结束即丢弃原始样本。
- 持久化内容：
  - 轨迹点附加派生字段（可选、向后兼容）：步频、步长估算、放置类别、置信度、运动状态；
  - 每秒/每分钟聚合：步频、步幅、垂直振幅/冲击代理、节奏稳定性；
  - 摘要：平均/最大步频、平均步长、放置分布、步频稳定性、估算距离标记。
- 不保存原始加速度/陀螺仪序列，不写调试原始日志到用户存储。

### 4.9 后台采集与性能

- 采样放在 `RunLocationService` 所在前台服务：Java/Kotlin 侧注册 `SensorManager`（线性加速度、陀螺仪、旋转矢量、可选气压计），批量 JNI 推给 Rust native worker。
- 采样率默认 50 Hz，需要时最高 100 Hz，低于 200 Hz 无需 `HIGH_SAMPLING_RATE_SENSORS`；使用回调自带的单调时间戳。
- 处理算法放 Rust 纯逻辑模块（如 `crates/run-motion` 或 `ext/rein-run` 的 sensor 模块），可在桌面用合成波形单测；Android 侧只做采集和馈送。
- 无每样本 JS 调用、无每样本堆分配；本地窗口定长环形缓冲；服务停止时注销监听并释放资源。
- 不把耗电当作否决条件，但仍要求性能优异：主线程零处理、后台稳定运行 1 小时无泄漏/无卡顿。

### 4.10 验收标准（传感器）

- [ ] 开始跑步后锁屏 30 分钟：步频、自动暂停/恢复、估算步幅持续更新，原始数据不落盘。
- [ ] 自动放置识别：手持/口袋/腰包分别走动/跑步，10 秒内稳定到对应类别；切换位置后能重新识别；低置信场景显示 `—`。
- [ ] 步频：与参考节拍/视频人工计数误差在可接受范围（目标 ≤2 spm，后续用真机标定）；节拍器可按目标步频震动/提示纠偏。
- [ ] 步幅/跑步机：GPS 稳定段自动校准后，室内/跑步机显示“估算”速度/距离，不冒充 GPS。
- [ ] 自动暂停/恢复：用户点击开始后静止自动停、重新规律跑动自动恢复；手动暂停后不会自动恢复。
- [ ] GPS 丢失短段：IMU 步频/步长可桥接估算并明确标记来源。
- [ ] 跑姿指标：口袋/腰包下产出趋势；手持低置信时不显示垂直振幅/冲击。
- [ ] 摘/放手机、看屏幕、站立操作手机不触发明显误暂停/误恢复。
- [ ] 所有传感器能力关闭时：不注册监听、不耗传感器、不影响纯 GPS 跑步。
- [ ] 单元测试覆盖：步频检测、放置分类、步长校准、自动暂停状态机、融合降级。

---

## 5. 模块拆分与测试策略

- `src/lib/tools/metronome.ts`：BPM/拍号/重音/Tap Tempo 纯逻辑。
- `src/lib/tools/interval.ts`：间歇/热身/组间循环状态机纯逻辑。
- `src/lib/tools/alerts.ts`：提示音/震动/语音计划与降级规则。
- `src/lib/tools/calculators.ts`：运动主页纯计算小工具。
- `apps/nsh-shell/ext/rein-run/`：native worker、定位/传感器/心率队列、恢复、JSONL 完整性、快照接口。
- Rust 传感器算法模块：步频、放置识别、步长校准、自动暂停状态机、融合、跑姿代理。
- Android 侧：`RunLocationService` 生命周期、`SensorManager` 采集、通知、权限、JNI 桥；音频服务/原生调度。
- 测试：
  - Rust：合成 IMU 波形单测、worker 消费与恢复、幂等、JSONL 半行截断、距离/配速口径。
  - Node：节拍器/间歇状态机/计算器/偏好存储容错。
  - `nsh test`：跑步页设置入口、工具页、运动主页看板、控制面与快照。
  - Android 真机/模拟器：后台 30–60 分钟、锁屏、杀进程、force-stop、蓝牙心率断连、后台音频、传感器放置与误暂停。

---

## 6. 实施进度（2026-12-16）

### 已落地
- Native 后台 worker：`RunTracker` 内部状态 `Arc<Mutex<Inner>>`，独立线程消费定位/IMU 队列并落盘；`poll` 只读快照；`START_STICKY` 恢复；测试覆盖无 JS poll 的后台入账。
- Android 传感器采集：`RunLocationService` 注册 `SensorManager`（线性加速度/陀螺仪约 50Hz），`nativeOnImu` 入队；服务声明 `location|mediaPlayback`；`nsh.json` 开启 `audio` 能力。
- 纯 Rust 算法 crate：`crates/run-motion`（放置识别、步频、步幅校准/室内估算、自动暂停状态机、融合、跑姿/疲劳代理，11 个单测）。
- 宿主接入：IMU 派生快照进入 live JSON，原始数据不落盘；finish 写 `*.motion.json` 摘要与 `motion_calibration.json` 校准表；自动暂停/恢复只在用户点击开始后生效，手动暂停不被覆盖。
- 引擎：新增 `motion_auto_pause` / `motion_auto_resume`，保留 v2 向量与手动暂停语义。
- Android 后台音频：`RunAudio.java`（HandlerThread 精确节拍排程、ToneGenerator 提示音、TextToSpeech、按绝对 epoch 时间排程循环/热身提示），`RunTracker.start_metronome/stop_metronome/play_cue/speak/schedule_interval/cancel_interval` 桥接；桌面/无 native 时回退 NSH Sound + 文字提示。
- 心率后台化：`rein-ble` JNI 回调在记录会话激活时直接追加 native Store（不依赖 JS 轮询），并保留 transport 队列供前台补读；`HeartRateNative.readSession` 支持进程被杀后的恢复合并；TS `HeartRateRecorder.start/recover` 对接 `beginNative/readNative`。
- 组间/热身循环器后台提示：开始/继续/跳过时把未来步骤切换与最后 3 秒倒计时按绝对 epoch 时间一次性排程到 Android HandlerThread；暂停/重置/完成时取消；native 排程成功时 JS 定时器只更新界面文案，避免双提示音。
- 工具纯逻辑：`src/lib/tools/{metronome,interval,alerts,calculators}.ts`（含 `buildIntervalCues` 生成后台绝对时间提示序列、配速/心率/步频目标区间解析），程序内 WAV 音色 `toolSounds.ts`，GPX 生成/解析/轨迹距离 `gpx.ts`，偏好 `runPrefs.ts`。
- 语音提醒目标区间：配置页可设置目标配速（±15s）、心率区间、步频区间并持久化在 `rein.run.voiceTargets.v1`，提醒评估接入目标（留空不触发，格式错误有提示）。
- 轨迹工具：GPX 预览、轨迹距离统计、导出当前轨迹为 `<run_id>.gpx`（native）、导入 GPX 文件预览（`Picker.pickFiles` + `parseGpx`，只读预览不修改当前记录）、使用导入轨迹回放（`ReplayRunSource`，明确标注演示/回放，不写入真实记录）。
- UI：跑步页右上角设置按钮 → 跑步专属配置（节拍器 / 语音音频提醒 / 组间、热身循环器 / 轨迹工具），运动主页下方纯计算小工具看板；跑步页专业数据新增运动传感器卡（步频/步幅/放置/跑姿/IMU 估算速度）。
- 自动化：node 410 tests、`rein-run-engine` 16、`run-motion` 11、`rein-run` 9、nsh UI 测试全部通过。

### 真机 / 模拟器验收（API 35 x86_64 模拟器，2026-12-16）
- 新 APK（versionCode 7, `dist/android/Rein.apk`）manifest 核验：
  - `RunLocationService` `foregroundServiceType=0x0000000A` = `location | mediaPlayback`；
  - 含 `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_LOCATION` / `FOREGROUND_SERVICE_MEDIA_PLAYBACK` / `POST_NOTIFICATIONS` / `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION`。
- 模拟器实测通过：
  - 跑步设置面板（节拍器 / 语音提醒 / 循环器 / 轨迹工具）正常打开与展示。
  - 开始跑步后前台服务运行（`isForeground=true types=0x0A`）；**锁屏 + HOME 后台 30 秒持续注入 geo fix，JSONL 3→51 行**，证明记录不依赖 JS/前台；回前台显示距离 0.09→0.12 km、39 轨迹点。
  - 自动暂停/继续移动自动恢复：后台期间出现自动暂停提示，继续注入移动 fixes 后提示消失恢复计数。
  - 手动暂停后继续注入移动 fixes 保持「已暂停 · 计时停止」，不会被传感器/GPS 自动恢复；长按 5 秒结束并保存成功。
  - 结束后写出 `run_*.motion.json`（派生指标，无原始 IMU）、`motion_calibration.json`，删除 `active_run.json`；设备应用目录无原始传感器文件。
  - 模拟器静态传感器下运动传感器卡如实显示 `—` / 自动识别中，无假数据。

### 仍待后续（非阻塞）
- 物理真机长测：锁屏 30–60 分钟、系统进程回收、真实蓝牙心率带断连、真实手机放置识别/步频步幅校准与后台 TTS/节拍器/循环器听感验收。
- GPX 分享到第三方应用尚未接入（GPX 预览/导出/导入预览/导入回放已可用）。
- 每公里/配速/心率/步频语音提醒仍由 JS 跑步 tick 触发 native 播报；锁屏后台时由节拍器/循环器的 native 排程覆盖，公里/配速/心率提醒需回到前台后补触发。
