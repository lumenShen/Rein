//! `rein-server` 进程入口：读取绑定地址、初始化日志、装配认证、启动 HTTP + WebSocket 网关。
//!
//! 启动分三道门槛，任一不满足都以**非零退出码**结束并打印可操作原因：
//!
//! 1. 日志格式与落盘目标（`REIN_LOG_FORMAT` / `REIN_LOG_SINK`，日志文件打不开即拒绝启动，
//!    见 [`rein_server::logging`]）、认证/发布配置（`REIN_ENV` / `REIN_AUTH_MODE` /
//!    `REIN_SERVER_SECRET` / `REIN_DEVICE_AUTOREGISTER` / `REIN_DEVICES_FILE`，见
//!    [`rein_server::auth::production_violations`]）、TLS 终止方声明（`REIN_TLS_MODE`：
//!    本服务不实现 TLS，`production` 必须声明 `terminated-by-proxy`，见
//!    [`rein_server::tls_config`]），以及写路径后端（`REIN_SERVER_STORE`：`production`
//!    必须是 `sqlite:<path>`，见 [`rein_server::store_config`]）。打开 SQLite 库或执行
//!    迁移失败同样在这里拒绝启动；
//! 2. `REIN_BIND` 能否解析成真实地址；
//! 3. 绑定地址与认证模式的组合（`insecure-dev` 只允许回环，生产下覆盖开关不生效）。

use std::net::{SocketAddr, ToSocketAddrs};
use std::process::ExitCode;
use std::sync::Arc;

use rein_server::auth::{BindAllowance, bind_allowance, read_allow_insecure_bind};
use rein_server::logging::{self, LogFormat, LogSink};
use rein_server::tls_config::{ENV_TLS_MODE, TlsMode};
use rein_server::{
    AppState, AuthMode, AuthState, INSECURE_DEV_AUTH_MODE, ReleaseEnv, SERVICE_NAME,
    ServerStoreConfig, WriteRateLimit, ai_runs_feature, app,
};

/// 未设置 `REIN_BIND` 时的默认监听地址。只绑本机回环：`insecure-dev` 模式下不得默认暴露到网络。
const DEFAULT_BIND: &str = "127.0.0.1:8080";

#[tokio::main]
async fn main() -> ExitCode {
    // 日志格式必须先定：`REIN_LOG_FORMAT` 非法时进程要拒绝启动，而这条原因本身也得
    // 以正确的格式输出（出问题的时候最不该依赖“日志配好了”这个前提）。
    let log_format: LogFormat = match logging::read_log_format() {
        Ok(format) => format,
        Err(error) => {
            // 订阅者尚未安装，tracing 宏此时是空操作，只能走 stderr。
            eprintln!("{SERVICE_NAME}: 日志配置错误，拒绝启动: {error}");
            return ExitCode::FAILURE;
        }
    };
    // 日志目标（`REIN_LOG_SINK`）必须在安装订阅者**之前**打开：审计日志要落盘时，
    // “文件打不开”必须在启动期变成非零退出码。等到第一条 `audit = true` 事件才发现
    // 写不进去，等于审计静默失效（理由见 `logging` 的模块文档）。
    let log_sink = match LogSink::from_env() {
        Ok(sink) => sink,
        Err(error) => {
            // 订阅者尚未安装，只能走 stderr。
            eprintln!("{SERVICE_NAME}: 日志配置错误，拒绝启动: {error}");
            return ExitCode::FAILURE;
        }
    };
    let log_output = match logging::open_sink(&log_sink) {
        Ok(output) => output,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 日志配置错误，拒绝启动: {error}");
            return ExitCode::FAILURE;
        }
    };
    // `RUST_LOG` 非法时不 panic：退回 `info`，让服务仍然可启动（配置错误不该拖垮进程）。
    logging::init(log_format, log_output);

    // 第一道门槛：认证与发布配置。
    // `ticket` 模式缺密钥、模式拼错、自动注册开关取值非法、`REIN_ENV=production` 却带着
    // 任何一条“开发期开关”，都必须在这里拒绝启动。静默降级成 `insecure-dev` 等于
    // “账号隔离消失但服务看起来正常”，是比直接退出严重得多的失败方式。
    let auth = match AuthState::from_env() {
        Ok(auth) => auth,
        Err(error) => {
            // stderr + tracing 双写：日志过滤器可能把错误关掉，但这类问题必须可见。
            eprintln!("{SERVICE_NAME}: 认证配置错误，拒绝启动: {error}");
            tracing::error!(error = %error, "认证配置错误，拒绝启动");
            return ExitCode::FAILURE;
        }
    };
    let env = auth.env;
    let auth_mode = auth.mode;

    // 第二道声明：TLS 终止方（`REIN_TLS_MODE`）。
    // 本进程**不实现** TLS（`axum::serve` 只跑明文 HTTP/WS），而票据是连接级 bearer 凭证：
    // 明文端口一旦对外可达，任何能抓包的人都能重放票据冒充账号。过去这里只有一条启动警告，
    // 而警告可以被忽略——进程照样“启动成功”并对外提供明文端口。因此把它变成声明：
    // `production` 不写 `terminated-by-proxy` 就拒绝启动（见 `tls_config` 的模块文档）。
    let tls_mode = match TlsMode::from_env(env) {
        Ok(mode) => mode,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: TLS 声明错误，拒绝启动: {error}");
            tracing::error!(error = %error, "TLS 声明错误，拒绝启动");
            return ExitCode::FAILURE;
        }
    };

    // 写入限流配置：取值非法时**拒绝启动**，与 `REIN_ENV` 的严格风格一致。
    // 静默回落到默认值会让部署方以为“限流已按我的意图生效”，而实际强度完全不同；
    // 注意 `0` / 未设置表示默认值，不是“关闭限流”（见 `WriteRateLimit::from_raw`）。
    let write_limit = match WriteRateLimit::from_env() {
        Ok(limit) => limit,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 写入限流配置错误，拒绝启动: {error}");
            tracing::error!(error = %error, "写入限流配置错误，拒绝启动");
            return ExitCode::FAILURE;
        }
    };

    let bind = std::env::var("REIN_BIND").unwrap_or_else(|_| DEFAULT_BIND.to_owned());

    // 写路径后端（`REIN_SERVER_STORE`）：语法与发布门槛都在这里过一次。
    // `production` + `memory` 必须在这里拒绝——内存后端重启即丢序号、幂等记录与会话归属，
    // 客户端 cursor 会永久错位，而进程本身看起来完全正常（见 `store_config` 的模块文档）。
    let store_config = match ServerStoreConfig::from_env(env) {
        Ok(config) => config,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 后端配置错误，拒绝启动: {error}");
            tracing::error!(error = %error, "REIN_SERVER_STORE 配置错误，拒绝启动");
            return ExitCode::FAILURE;
        }
    };
    // 打开后端（SQLite 会在这里执行迁移）：迁移失败必须拒绝启动。带着半套 schema 提供服务
    // 会让写入在运行期随机失败，而“哪张表缺列”要到生产数据上才会暴露。
    let backend = match store_config.open_backend() {
        Ok(backend) => backend,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 打开写路径后端失败，拒绝启动: {error}");
            tracing::error!(error = %error, "打开写路径后端失败，拒绝启动");
            return ExitCode::FAILURE;
        }
    };

    // 第二道门槛：绑定地址必须先解析成真正会监听的 IP 集合，再谈“允不允许”。
    // 拒绝时打印可操作原因并非零退出，而不是等部署方从访问日志里发现。
    let bind_addrs = match resolve_bind(&bind) {
        Ok(addrs) => addrs,
        Err(reason) => {
            eprintln!("{SERVICE_NAME}: {reason}");
            tracing::error!(bind = %bind, reason = %reason, "监听地址无法解析，拒绝启动");
            return ExitCode::FAILURE;
        }
    };
    let allow_insecure_bind = match read_allow_insecure_bind() {
        Ok(allow) => allow,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 认证配置错误，拒绝启动: {error}");
            tracing::error!(error = %error, "认证配置错误，拒绝启动");
            return ExitCode::FAILURE;
        }
    };
    for addr in &bind_addrs {
        // 第三道门槛：地址与认证模式的组合。`insecure-dev` 意味着“账号来自客户端自报”，
        // 一旦监听在非回环地址上，它与“对网络开放的无认证服务”行为完全一致，而 `/healthz`
        // 依然正常——这正是最危险的“安全属性静默降级”。生产环境下覆盖开关不生效（见
        // `bind_allowance`）：`REIN_ALLOW_INSECURE_BIND` 不能把一条发布声明变回开发模式。
        match bind_allowance(env, auth_mode, addr, allow_insecure_bind) {
            Ok(BindAllowance::Safe) => {}
            Ok(BindAllowance::InsecureOverride(addr)) => {
                // 这条警告每次启动都必须出现：覆盖开关的价值在于提醒，而不是在日志里消失。
                eprintln!(
                    "{SERVICE_NAME}: 警告：{INSECURE_DEV_AUTH_MODE} 模式将通过 {addr} 对外监听\
                     （由环境变量放行）。事件与票据明文传输、账号可被冒充，任何能连到端口的人\
                     都能读任意账号，绝不能用于生产环境。"
                );
                tracing::warn!(
                    addr = %addr,
                    auth_mode = INSECURE_DEV_AUTH_MODE,
                    "不安全绑定已放行：事件与票据明文传输、账号可被冒充；仅限受控联调环境"
                );
            }
            Err(error) => {
                eprintln!("{SERVICE_NAME}: 拒绝启动: {error}");
                tracing::error!(error = %error, "绑定地址与认证模式不兼容，拒绝启动");
                return ExitCode::FAILURE;
            }
        }
    }

    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 绑定 {bind} 失败: {error}");
            tracing::error!(addr = %bind, error = %error, "绑定监听地址失败");
            return ExitCode::FAILURE;
        }
    };

    // 启动摘要用真实的监听地址：`REIN_BIND=host:0` 让内核挑端口时，摘要里必须写端口，
    // 否则运维拿着“绑定成功”的日志也找不到服务。
    let bound = listener
        .local_addr()
        .map_or_else(|_| bind.clone(), |addr| addr.to_string());
    let device_autoregister = auth.autoregister();

    // 一行结构化摘要：环境、认证模式、绑定地址、写路径后端、TLS 终止方声明、Run 能力、
    // 设备自动注册、设备持久化、日志格式与落盘目标。
    // 这些字段正是“这份进程到底是不是在按发布要求跑”的全部判据；放在同一行是为了让
    // `grep` 与日志平台一次就能取证，而不是让人去拼三条日志。
    // `server_store=memory` 表示序号/幂等/归属只存在进程内（重启即丢）；
    // `server_store=sqlite:<path>` 表示它们落在该文件里，重启后仍按同一套 `seq` 补发。
    // `devices=memory` 表示设备只存在进程内（重启即丢）；配了文件时这里是文件路径。
    // `devices_load_failed=true` 表示快照没读成功、当前用的是空表——这一条必须与其它
    // 字段并排出现，否则“正在用空设备表服务”很容易被一条 warn 之外的输出淹没。
    tracing::info!(
        service = SERVICE_NAME,
        env = env.as_str(),
        auth_mode = auth_mode.as_str(),
        addr = %bound,
        server_store = %store_config.summary(),
        tls_mode = tls_mode.as_str(),
        ai_runs = %ai_runs_feature(),
        device_autoregister,
        devices = %auth.devices_source(),
        devices_load_failed = auth.devices_load_failed(),
        log_format = log_format.as_str(),
        log_sink = %log_sink,
        write_rate_per_second = write_limit.per_second_rate(),
        write_rate_burst = write_limit.burst_capacity(),
        version = env!("CARGO_PKG_VERSION"),
        protocol_version = rein_protocol::PROTOCOL_VERSION,
        "rein-server 启动配置摘要"
    );
    // 同一行再写一份到 stderr：`RUST_LOG=error` 时 tracing 不会输出 info，而“这份配置
    // 声明了什么环境”属于必须可见的事实（排查问题的第一条线索）。
    eprintln!(
        "{SERVICE_NAME}: 启动配置 env={} auth_mode={} bind={} server_store={} tls_mode={} \
         ai_runs={} device_autoregister={} devices={} devices_load_failed={} log_format={} \
         log_sink={} write_rate={}/s burst={}",
        env.as_str(),
        auth_mode.as_str(),
        bound,
        store_config.summary(),
        tls_mode.as_str(),
        ai_runs_feature(),
        device_autoregister,
        auth.devices_source(),
        auth.devices_load_failed(),
        log_format.as_str(),
        log_sink,
        write_limit.per_second_rate(),
        write_limit.burst_capacity()
    );

    // TLS 终止方声明必须每次启动都出现在日志里：它是“这份进程的明文端口是否允许对外”
    // 的唯一声明，读日志的人（与日志平台）要能直接取证，而不是去猜环境变量。
    log_tls_mode(env, tls_mode);

    if auth.devices_load_failed() {
        // dev 下允许带空表继续跑，但“所有已配对设备都会失去授权”这件事必须喊出来：
        // 用户看到的是“谁都连不上”，而日志里只有一条 warn 时不会有人想到设备表。
        eprintln!(
            "{SERVICE_NAME}: 警告：{}=true，设备快照未能加载，当前以空设备表运行。\
             已配对设备的票据会全部失效；下一次注册/撤销会覆盖原快照文件。",
            rein_server::devices::DEVICES_LOAD_FAILED_FIELD
        );
        tracing::error!(
            devices = %auth.devices_source(),
            "设备快照加载失败：以空设备表运行，已配对设备的票据将全部失效（dev 模式下允许继续）"
        );
    }

    if auth_mode == AuthMode::InsecureDev {
        // 这条 warn 是刻意的发布门槛：读到它的人必须知道当前账号隔离完全依赖客户端自觉。
        tracing::warn!(
            auth_mode = INSECURE_DEV_AUTH_MODE,
            "未认证：仅限本机开发。任何能连到端口的人都能读任意账号的历史事件，禁止用于生产环境"
        );
    }
    if env.is_production() {
        // 生产下没有一条配置路径能以无认证方式对外监听：`production_violations` 拒绝
        // `insecure-dev`，`bind_allowance` 忽略覆盖开关。这里把结论也打出来，
        // 让“发布形态”在日志里可取证，而不是只能靠读代码确认。
        tracing::info!(
            env = env.as_str(),
            allow_insecure_bind,
            "生产模式：覆盖开关不生效，认证模式固定为 ticket"
        );
    }

    let state =
        Arc::new(AppState::with_backend(auth, write_limit, backend).with_tls_mode(tls_mode));

    // 装载账号级「以后都不用问」：落在 providers.json 里，与模型配置同一份文件。
    state.load_standing_from_disk();

    // 后台预热已缓存的本地记忆向量模型（只加载已落盘的 ONNX，绝不触发静默下载）。
    let warmup_state = state.clone();
    tokio::task::spawn_blocking(move || {
        warmup_state.warm_up_memory_embedding();
    });

    // 每日 reflect 的定时器。
    //
    // 需要显式指定账号（`REIN_REFLECT_ACCOUNT`）：本服务还没有"账号清单"这种东西，
    // 猜一个账号去总结别人的对话是绝对不行的。等账号注册表落地后，这里改成遍历。
    if let Ok(raw) = std::env::var("REIN_REFLECT_ACCOUNT") {
        match rein_domain::ids::AccountId::parse(raw.trim()) {
            Ok(account) => {
                let reflect_state = state.clone();
                tokio::spawn(async move {
                    rein_server::routes_reflect::daily_reflect_loop(reflect_state, account).await;
                });
                tracing::info!(account = %account, "每日 reflect 定时器已启动（本地 21 点后执行）");
            }
            Err(error) => tracing::warn!(
                raw = %raw,
                error = %error,
                "REIN_REFLECT_ACCOUNT 不是合法的账号 ID，每日 reflect 不会自动执行"
            ),
        }
    }
    if let Err(error) = axum::serve(listener, app(state))
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        eprintln!("{SERVICE_NAME}: 服务异常退出: {error}");
        tracing::error!(error = %error, "服务异常退出");
        return ExitCode::FAILURE;
    }

    tracing::info!("rein-server 已停止");
    ExitCode::SUCCESS
}

/// 启动时必须可见的 TLS 终止方声明。
///
/// # 为什么这里不再是“一条统一警告”
///
/// 过去的写法是：只要 `REIN_ENV=production` 就打一条“未实现 TLS，必须由前置代理终止”的
/// 警告。它的问题不是措辞，而是**没有判定**：无论是“部署方已经配好前置代理”还是“有人把
/// 明文端口暴露到了公网”，日志完全一样，进程行为也完全一样。
///
/// 现在判定上移到了启动门槛（`TlsMode::from_env` + `tls_config::tls_violations`）：
/// `production` 没有声明 `terminated-by-proxy` 就根本起不来。因此能走到这里的只有两种形态，
/// 各自对应一条**语义不同**的日志：
///
/// - `terminated-by-proxy`：`info`。这是一份合法的发布声明，重复用 `warn`/`error` 只会让
///   真正的告警变噪音；它记录的是一条**部署事实**（TLS 由前置代理终止，明文只应回源到
///   回环/内网）。
/// - `disabled`：`warn` + stderr。只可能出现在 `dev`；这条警告仍然是必要的，因为本机开发
///   最容易顺手绑到 `0.0.0.0`。
fn log_tls_mode(env: ReleaseEnv, mode: TlsMode) {
    match mode {
        TlsMode::TerminatedByProxy => tracing::info!(
            env = env.as_str(),
            tls_mode = mode.as_str(),
            "TLS 终止方已声明为前置代理：本进程只提供明文 HTTP/WS，必须确保明文流量只来自\
             回环/内网的前置代理（本服务不实现 TLS）"
        ),
        TlsMode::Disabled => {
            eprintln!(
                "{SERVICE_NAME}: 警告：未声明 {ENV_TLS_MODE}（当前 {}）。本服务不实现 TLS，\
                 当前进程的端口就是明文入口；任何能抓包的人都能重放票据冒充账号。\
                 仅限本机开发，生产环境请声明 {}=terminated-by-proxy。",
                mode.as_str(),
                ENV_TLS_MODE
            );
            tracing::warn!(
                env = env.as_str(),
                tls_mode = mode.as_str(),
                "未声明 TLS 终止方：进程对外提供明文 HTTP/WS，票据可被抓包重放；仅限受控联调环境"
            );
        }
    }
}

/// 把 `REIN_BIND` 解析成真正会监听的地址集合。
///
/// 解析而不是字符串比较：`REIN_BIND` 允许写 `localhost:8080`，回环判定必须针对解析后的
/// IP（`localhost` 可能同时给出 `127.0.0.1` 与 `::1`），否则一条“看起来是本机”的配置
/// 就会绕过检查。返回全部地址：只要其中有一个非回环地址，`insecure-dev` 就必须被拒绝。
fn resolve_bind(raw: &str) -> Result<Vec<SocketAddr>, String> {
    let addrs: Vec<SocketAddr> = raw
        .to_socket_addrs()
        .map_err(|error| format!("无法解析 REIN_BIND={raw:?}: {error}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("REIN_BIND={raw:?} 没有解析出任何监听地址"));
    }
    Ok(addrs)
}

/// 优雅关闭信号。
///
/// Windows 与 Unix 都用 `ctrl_c`；监听失败只告警并立即返回，避免服务因信号后端不可用
/// 而无法优雅退出（默认行为仍可通过结束进程完成）。
async fn shutdown_signal() {
    match tokio::signal::ctrl_c().await {
        Ok(()) => tracing::info!("收到关闭信号（Ctrl+C），开始优雅关闭"),
        Err(error) => tracing::warn!(error = %error, "无法监听关闭信号，立即结束等待"),
    }
}
