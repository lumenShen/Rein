//! `storage-sqlite` 子模块共享的外部导入。
//!
//! 各子模块统一 `use crate::imports::*;`，避免同一份导入列表在 10 多个文件里重复维护。
#![allow(unused_imports)]

pub(crate) use std::fmt;
pub(crate) use std::path::{Path, PathBuf};
pub(crate) use std::sync::{Mutex, MutexGuard};
pub(crate) use std::time::Duration;

pub(crate) use rein_domain::DomainError;
pub(crate) use rein_domain::agenda::{AgendaItem, AgendaStatus};
pub(crate) use rein_domain::ids::{
    AccountId, ConversationId, EntityId, MessageId, OpId, RunId, StreamId,
};
pub(crate) use rein_domain::message::{MessagePart, MessageState, TextFormat, search_projection};
pub(crate) use rein_domain::task::Task;
pub(crate) use rein_domain::time::Timestamp;
pub(crate) use rein_domain::timer::TimerDoc;
pub(crate) use rein_protocol::EventEnvelope;
pub(crate) use rein_storage::error::StorageError;
pub(crate) use rein_storage::migrations::{Migration, validate_migrations};
pub(crate) use rein_storage::repo::{
    AgendaRepository, AppliedOpStore, ApplyOutcome, CONVERSATION_TITLE_MAX_LEN,
    ConversationRepository, ConversationView, CursorStore, EventStore, MESSAGE_PAGE_MAX_LIMIT,
    MessageContent, MessageRepository, MessageRole, MessageSearchHit, MessageView, OutboxStore,
    PendingOp,
    PendingOpState,
    ProjectionSync, RunRepository, RunView, TaskRepository, TimerRepository, run_state,
};
pub(crate) use rusqlite::{
    Connection, OptionalExtension, Transaction, TransactionBehavior, params,
};
