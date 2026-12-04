//! `rein-server` 进程入口：读取绑定地址、初始化日志、启动 HTTP + WebSocket 网关。

use std::process::ExitCode;

use rein_server::{INSECURE_DEV_AUTH_MODE, SERVICE_NAME, app, shared_state};
use tracing_subscriber::EnvFilter;

/// 未设置 `REIN_BIND` 时的默认监听地址。只绑本机回环：骨架阶段无认证，不得默认暴露到网络。
const DEFAULT_BIND: &str = "127.0.0.1:8080";

#[tokio::main]
async fn main() -> ExitCode {
    // `RUST_LOG` 非法时不 panic：退回 `info`，让服务仍然可启动（配置错误不该拖垮进程）。
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let bind = std::env::var("REIN_BIND").unwrap_or_else(|_| DEFAULT_BIND.to_owned());
    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("{SERVICE_NAME}: 绑定 {bind} 失败: {error}");
            tracing::error!(addr = %bind, error = %error, "绑定监听地址失败");
            return ExitCode::FAILURE;
        }
    };

    let auth_mode = INSECURE_DEV_AUTH_MODE;
    tracing::info!(
        service = SERVICE_NAME,
        addr = %bind,
        auth_mode,
        version = env!("CARGO_PKG_VERSION"),
        protocol_version = rein_protocol::PROTOCOL_VERSION,
        "rein-server 启动"
    );
    // 这条 warn 是刻意的发布门槛：读到它的人必须知道当前账号隔离完全依赖客户端自觉。
    tracing::warn!(
        auth_mode,
        "未实现真实认证：账号来自 Hello 的 requested_account_id，设备来自 Hello，禁止用于生产环境"
    );

    let state = shared_state();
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
