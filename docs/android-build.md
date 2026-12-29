# Android 构建与签名

> 目标读者：要产出可安装的 Rein v3 Android APK 的人。
> 唯一受支持的打包入口是 [`scripts/build-android-apk.mjs`](../scripts/build-android-apk.mjs)；包名、签名与 ABI 参数都在脚本与 `secrets/android/` 里定，别在命令行临时拼。
> 验证范围见 [`docs/verification/2026-12-12-android-apk-and-system-bars.md`](verification/2026-12-12-android-apk-and-system-bars.md)：**Android 15 x86_64 模拟器通过；真机仅部分验证**（详见该记录 §6）。

## 1. 前置条件

| 项 | 要求 |
|---|---|
| NSH 工具链 | `nsh` 在 PATH 中；`apps/nsh-shell/nsh.json` 要求 `nsh >= 0.9`（验证记录使用 `nsh 0.8.1`，为历史环境） |
| Android 运行组件 | 首次打包前执行一次 `nsh component add android`，`nsh component list` 应能看到 `android` |
| JDK / 签名工具 | 可用的 `keytool` 与 `apksigner`（验证环境为 JDK 25） |
| Android SDK | `aapt2`、`apksigner`（build-tools）与 `adb`（platform-tools）；模拟器验证使用 build-tools 35.0.0、Android 15 (API 35) x86_64 |
| 原生扩展 | `ext/rein-run`、`ext/rein-ble` 的 Android jar 由 `nsh.json` 的 `android.libraries` 声明；升级原生代码后需按仓库扩展构建流程重新产出 |

`nsh` 不在 PATH 时脚本会直接报错退出；`nsh` 版本升级单独提交，不在打包现场临时换版本。

## 2. 签名（密钥库与 keystore.properties）

签名材料全部放在 `secrets/android/`，`secrets/` 已在 `.gitignore` 中，**绝不入库、不贴进 Issue/日志**。脚本要求两个文件：

```text
secrets/android/
├── rein-v3-release.jks        # PKCS12 密钥库
└── keystore.properties        # 四项字段，见下
```

1. 生成密钥库（示例参数：RSA 4096、PKCS12；`alias` 可自定，但要与 `keystore.properties` 一致）：

   ```bash
   mkdir -p secrets/android
   keytool -genkeypair -v \
     -keystore secrets/android/rein-v3-release.jks \
     -storetype PKCS12 \
     -alias rein-release \
     -keyalg RSA -keysize 4096 -validity 10000
   ```

2. 新建 `secrets/android/keystore.properties`（**四个字段缺一不可**）：

   ```properties
   storeFile=secrets/android/rein-v3-release.jks
   storePassword=<密钥库口令>
   keyAlias=rein-release
   keyPassword=<密钥口令，PKCS12 通常与库口令一致>
   ```

   - `storeFile` 相对**仓库根目录**解析（也可写绝对路径），`secrets/` 已整体被 `.gitignore` 排除；
   - 脚本用 `storePassword` + `keyAlias` 调 `nsh package --keystore …`，并打印命令时把口令替换为 `***`；
   - 密钥库或 `keystore.properties` 缺失时脚本在构建前就会失败，不会产出未签名包；
   - 换密钥库等于换签名，老版本无法覆盖升级；换包名等于换应用身份，升级安装与数据继承全部作废（包名 `com.gozaoo.rein.v3` 固定写在脚本里）。

## 3. 构建

在仓库根目录执行（脚本自行切到 `apps/nsh-shell` 调 `nsh`）：

```bash
node scripts/build-android-apk.mjs                        # 默认 arm64-v8a（真机）
node scripts/build-android-apk.mjs --abi x86_64            # 模拟器
node scripts/build-android-apk.mjs --abi arm64-v8a,x86_64  # 多 ABI
node scripts/build-android-apk.mjs --out dist/android      # 自定义输出目录（默认 dist/android）
```

`--` 之后的参数原样交给 `nsh`（例如 `-- --run --device emulator-5554`）。脚本成功后会逐个打印产物路径、包名、ABI、体积与 SHA-256；**构建失败不会留下“旧 APK 冒充新构建”的错觉**（退出码即 `nsh` 的退出码）。

## 4. 安装与验证

```bash
# 验签与包信息
apksigner verify --print-certs -v dist/android/Rein.apk
aapt2 dump badging dist/android/Rein.apk

# 安装并启动（模拟器或已连接的真机）
adb install -r dist/android/Rein.apk
```

- 包名固定 `com.gozaoo.rein.v3`；验证记录中 `minSdk 26`、`targetSdk 35`，`v1/v2/v3` 三种签名方案均通过；
- 真机（Xiaomi / HyperOS）首次安装若报 `INSTALL_FAILED_USER_RESTRICTED: Invalid apk`，先开启系统「USB 安装」再重试；
- 装好后至少检查：冷启动、竖屏状态栏、底部手势条让位、软键盘、深色模式、横屏与旋转（这些正是系统栏/安全区契约的回归点，规则见 [`apps/android-host/README.md`](../apps/android-host/README.md)）。

## 5. 已知告警与边界

- **「the app's own library did not build，使用预编译运行时」** 是预期告警：这是 TSX-only 应用，`libnsh.so` 使用 NSH 自带的官方运行时；要自建原生库需另配 cargo + NDK 的 android target，当前不做。
- **真机未全量验收**：2026-12-12 的真机验证只覆盖安装、启动、顶部安全区与训练页顶栏；HyperOS 的 `safeArea().bottom = 0` 底部让位、键盘/深色/横屏与横向分页卡顿仍待真机复测，详见验证记录 §6。
- **未覆盖**：三键导航、折叠屏/分屏、字体缩放、输入法候选条高度差异、包体积/内存/耗电。模拟器结果不能作为发布依据。
- 应用清单与权限（定位、前台服务、蓝牙等）在 [`apps/nsh-shell/nsh.json`](../apps/nsh-shell/nsh.json)；原生宿主定位与安全区契约见 [`apps/android-host/README.md`](../apps/android-host/README.md)。

## 6. 相关文件

| 文件 | 作用 |
|---|---|
| [`scripts/build-android-apk.mjs`](../scripts/build-android-apk.mjs) | 唯一打包入口：签名校验、ABI/输出参数、SHA-256 摘要 |
| [`apps/nsh-shell/nsh.json`](../apps/nsh-shell/nsh.json) | 应用 ID、版本、Android 权限 / 服务 / 原生库声明 |
| [`apps/android-host/README.md`](../apps/android-host/README.md) | 原生宿主职责、悬浮窗方案与系统栏安全区契约 |
| [`docs/verification/2026-12-12-android-apk-and-system-bars.md`](verification/2026-12-12-android-apk-and-system-bars.md) | 模拟器与真机的构建、签名、安装和系统栏验收记录 |
