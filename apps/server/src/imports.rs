//! `rein-server` 服务端子模块共享的外部导入。
//!
//! 每个子模块统一 `use crate::imports::*;`，再按需 glob 引入兄弟模块，
//! 避免同一份导入列表在多个文件里重复维护。
#![allow(unused_imports)]

// 兄弟模块本身也被引用（`auth::bind_is_allowed`、`routes_conv::AccountAuth` 等），
// 因此把模块名一并导出，替代原先“大家都住在 crate 根”的隐式作用域。
pub(crate) use crate::{
    auth, backend, devices, health, logging, metrics, routes_account_delete, routes_advice,
    routes_agenda, routes_agenda_write, routes_conv, routes_conversations_list, routes_export,
    routes_messages, routes_run, routes_timer, store_config, tls_config,
};

pub(crate) use std::collections::{BTreeMap, BTreeSet};
pub(crate) use std::sync::atomic::{AtomicU64, Ordering};
pub(crate) use std::sync::{Arc, Mutex, PoisonError};
pub(crate) use std::time::Instant;

pub(crate) use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
pub(crate) use axum::extract::{FromRequestParts, State};
pub(crate) use axum::http::StatusCode;
pub(crate) use axum::http::header::CONTENT_TYPE;
pub(crate) use axum::http::request::Parts;
pub(crate) use axum::response::{IntoResponse, Response};
pub(crate) use axum::routing::{delete, get, post, put};
pub(crate) use axum::{Json, Router};
pub(crate) use serde_json::{Value, json};
pub(crate) use tower_http::trace::TraceLayer;

pub(crate) use rein_domain::ids::{
    AccountId, ConversationId, DeviceId, MessageId, RunId, StreamId,
};
pub(crate) use rein_domain::time::Timestamp;
pub(crate) use rein_identity::VerifiedSession;
pub(crate) use rein_protocol::{
    Ack, AckStatus, ChannelKind, ClientFrame, ErrorCode, EventEnvelope, MIN_SUPPORTED_VERSION,
    PROTOCOL_VERSION, Pong, ProtocolError, ReadyState, ResyncReason, ResyncRequired,
    ServerError as ProtocolServerError, ServerFrame, Snapshot, Subscription, SubscriptionReady,
    Welcome, ensure_supported,
};
pub(crate) use rein_server_core::{
    CommandContext, CommandService, PolicyViolation, ServerError as CoreServerError, Submission,
};
pub(crate) use rein_server_sync::{Hub, PublishReport};

pub(crate) use crate::auth::{AuthError, AuthMode, AuthState, ReleaseEnv};
pub(crate) use crate::backend::{
    AgendaProjectionView, Backend, BackendError, ProjectionView, ReplayGap, ReplayPage,
    ReplayResult, TimerProjectionView,
};
pub(crate) use crate::metrics::{CommandOutcome, Metrics};
pub(crate) use crate::store_config::{ServerStoreConfig, ServerStoreConfigError};
pub(crate) use crate::tls_config::{TlsMode, TlsModeError, TlsViolation};
