//! 记忆向量化引擎：本地 `multilingual-e5-small`（ONNX CPU，384 维）+ 服务商 `/embeddings` + 零下载兜底。
//!
//! 移植自 AI-Bulter `memory/embedder.rs` 与 `memory/remote_embedder.rs`，适配 Rein 的同步
//! [`rein_agent_core::MemoryEmbedder`] 端口：
//!
//! 1. **本地内置模型（`source = "local"`）**：`intfloat/multilingual-e5-small`（384 维，`query: ` /
//!    `passage: ` 前缀，均值池化 + L2 归一化）。只从本地缓存加载，**对话路径绝不静默下载**；
//!    用户通过接口显式触发下载（`HF_ENDPOINT` → `hf-mirror.com` → `huggingface.co`）或离线
//!    导入 zip/目录。尚未下载时自动退回 [`LocalHashEmbedder`] 保证对话不中断。
//! 2. **云端 / 自托管词嵌入（`source = "remote"`）**：复用任意已配置服务商（OpenAI / 硅基流动 /
//!    阿里云百炼 / 本地 Ollama 等）的 `POST {base}/embeddings`。
//! 3. **向量缓存**：按 `(model_namespace, content_hash)` 缓存文档向量，重复对话只编码当前
//!    查询（千条库 CPU 延迟数十毫秒，满足论文实时门控目标）。

use std::collections::{BTreeMap, HashMap};
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use fastembed::{
    InitOptionsUserDefined, Pooling, TextEmbedding, TokenizerFiles, UserDefinedEmbeddingModel,
};
use rein_agent_core::memory_select::{
    EmbeddedBatch, LocalHashEmbedder, MemoryEmbedder, NEURAL_PREINJECT_MIN_SCORE, content_cache_key,
};
use rein_model_openai::{JsonFileStore, ProviderRegistry, StoredEmbeddingConfig};
use serde::Serialize;

/// 本地内置向量模型标识（与 AI-Bulter 及论文实验完全一致）。
pub const LOCAL_EMBEDDING_MODEL_ID: &str = "multilingual-e5-small";
/// 本地内置向量维度。
pub const LOCAL_EMBEDDING_DIM: usize = 384;

const MODEL_REPO: &str = "intfloat/multilingual-e5-small";
const MODEL_MAX_LENGTH: usize = 512;
const DEFAULT_DOWNLOAD_BASE: &str = "https://hf-mirror.com";
const FALLBACK_DOWNLOAD_BASE: &str = "https://huggingface.co";
const PROGRESS_UPDATE_BYTES: u64 = 512 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_CACHED_VECTORS: usize = 10_000;

/// 需要缓存的 5 个 ONNX + Tokenizer 文件：`(仓库相对路径, 本地扁平文件名)`。
const MODEL_FILES: [(&str, &str); 5] = [
    ("onnx/model.onnx", "model.onnx"),
    ("tokenizer.json", "tokenizer.json"),
    ("config.json", "config.json"),
    ("special_tokens_map.json", "special_tokens_map.json"),
    ("tokenizer_config.json", "tokenizer_config.json"),
];

enum LoadedModel {
    NotLoaded,
    Loading,
    Ready(Arc<Mutex<TextEmbedding>>),
    Failed(String),
}

#[derive(Debug, Clone, Default)]
struct DownloadProgress {
    downloaded_bytes: u64,
    total_bytes: u64,
    current_file: Option<String>,
    files_done: usize,
    session_downloaded_bytes: u64,
    session_total_bytes: u64,
}

#[derive(Debug, Clone, Default)]
struct RemoteRuntime {
    key: Option<String>,
    dim: usize,
    last_error: Option<String>,
}

/// 对外暴露的记忆向量模型状态快照。
#[derive(Debug, Clone, Serialize)]
pub struct MemoryEmbeddingStatusView {
    /// 当前配置的来源：`local` 或 `remote`。
    pub source: String,
    /// 当前实际生效的推理后端：`local_onnx` / `remote_api` / `local_hash_fallback`。
    pub active_backend: &'static str,
    /// 面向界面的整体状态：`not_loaded` / `loading` / `ready` / `failed`。
    pub state: &'static str,
    /// 当前配置的模型 ID。
    pub model: String,
    /// 当前向量维度（未知时为 0）。
    pub dim: usize,
    /// 本地模型缓存根目录。
    pub cache_dir: String,
    /// 本地 5 个模型文件是否已全部就位。
    pub cache_ready: bool,
    /// 当前下载/加载阶段：`idle` / `downloading` / `loading`。
    pub phase: &'static str,
    pub files_done: usize,
    pub files_total: usize,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub overall_downloaded_bytes: u64,
    pub overall_total_bytes: u64,
    pub overall_percent: f64,
    pub current_file: Option<String>,
    pub error: Option<String>,
    /// 远程来源绑定的服务商 ID 与名称。
    pub provider_id: Option<String>,
    pub provider_name: Option<String>,
    /// 本地模型独立状态（切到远程来源时仍可见本地就绪度）。
    pub local_state: &'static str,
    pub local_model: &'static str,
    pub local_dim: usize,
    pub local_error: Option<String>,
    /// 当前账号活跃记忆总数。
    pub total_memory_count: usize,
    /// 已缓存的向量条数（用于观测命中率）。
    pub cached_vectors: usize,
}

/// 词嵌入连通性测试结果。
#[derive(Debug, Clone, Serialize)]
pub struct EmbeddingTestResult {
    pub ok: bool,
    pub message: String,
    pub latency_ms: u64,
    pub dim: Option<usize>,
}

/// 服务端记忆向量化引擎。
pub struct ServerMemoryEmbedder {
    cache_dir: PathBuf,
    init_lock: Mutex<()>,
    local_model: Mutex<LoadedModel>,
    progress: Mutex<DownloadProgress>,
    remote_runtime: Mutex<RemoteRuntime>,
    vector_cache: Mutex<HashMap<u64, Vec<f32>>>,
}

impl std::fmt::Debug for ServerMemoryEmbedder {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerMemoryEmbedder")
            .field("cache_dir", &self.cache_dir)
            .finish()
    }
}

impl ServerMemoryEmbedder {
    /// 按环境变量决定缓存路径：`FASTEMBED_CACHE_DIR` 优先，其次 `<REIN_CONFIG_DIR>/models/fastembed`。
    #[must_use]
    pub fn from_env() -> Self {
        let cache_dir = std::env::var_os("FASTEMBED_CACHE_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let dir = std::env::var("REIN_CONFIG_DIR")
                    .ok()
                    .map(|value| value.trim().to_owned())
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| ".rein".to_owned());
                Path::new(&dir).join("models").join("fastembed")
            });
        Self::new(cache_dir)
    }

    /// 用指定缓存根目录构造（测试用独立临时目录）。
    #[must_use]
    pub fn new(cache_dir: impl Into<PathBuf>) -> Self {
        let raw = cache_dir.into();
        let cache_dir = std::path::absolute(&raw).unwrap_or(raw);
        Self {
            cache_dir,
            init_lock: Mutex::new(()),
            local_model: Mutex::new(LoadedModel::NotLoaded),
            progress: Mutex::new(DownloadProgress::default()),
            remote_runtime: Mutex::new(RemoteRuntime::default()),
            vector_cache: Mutex::new(HashMap::new()),
        }
    }

    /// 本地缓存根目录。
    #[must_use]
    pub fn cache_dir(&self) -> &Path {
        &self.cache_dir
    }

    /// 当前持久化（加环境变量覆盖）的词嵌入配置。
    #[must_use]
    pub fn current_config(&self) -> StoredEmbeddingConfig {
        let store = JsonFileStore::from_env();
        ProviderRegistry::load_embedding_config(&store).unwrap_or_default()
    }

    /// 启动预热：只加载本地已完整缓存的 ONNX 模型，绝不触发下载。
    pub fn warm_up_cached(&self) {
        if self.current_config().source != "local" {
            return;
        }
        if !model_cache_complete(&self.cache_dir) {
            return;
        }
        if let Err(reason) = self.load_cached_local_model() {
            tracing::warn!(reason = %reason, "本地记忆向量模型预热失败，将使用轻量兜底");
        }
    }

    /// 显式下载缺失文件并加载本地 `multilingual-e5-small` 模型（阻塞操作，需在阻塞线程调用）。
    pub fn download_and_load_local(&self) -> Result<(), String> {
        if self.ready_local_model().is_some() {
            return Ok(());
        }
        let _guard = self
            .init_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if self.ready_local_model().is_some() {
            return Ok(());
        }

        self.set_local_state(LoadedModel::Loading);
        if let Err(detail) = ensure_model_files(&self.cache_dir, &self.progress) {
            self.set_local_state(LoadedModel::Failed(detail.clone()));
            return Err(detail);
        }
        match load_local_onnx(&self.cache_dir) {
            Ok(model) => {
                self.set_local_state(LoadedModel::Ready(Arc::new(Mutex::new(model))));
                Ok(())
            }
            Err(detail) => {
                self.set_local_state(LoadedModel::Failed(detail.clone()));
                Err(detail)
            }
        }
    }

    /// 从本地 `.zip` 压缩包或目录离线导入 5 个模型文件，并尝试加载到内存。
    pub fn import_local_from(&self, source: &Path) -> Result<Vec<String>, String> {
        if !source.exists() {
            return Err(format!("导入路径不存在：{}", source.display()));
        }
        let _guard = self
            .init_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let dir = model_dir(&self.cache_dir);
        std::fs::create_dir_all(&dir)
            .map_err(|error| format!("建不了模型目录 {}：{error}", dir.display()))?;

        let required: Vec<&'static str> = MODEL_FILES.iter().map(|(_, local)| *local).collect();
        let mut collected: BTreeMap<&'static str, Vec<u8>> = BTreeMap::new();
        if source.is_dir() {
            collect_model_files_from_dir(source, &required, &mut collected)?;
        } else {
            collect_model_files_from_zip(source, &required, &mut collected)?;
        }

        let missing: Vec<&str> = required
            .iter()
            .copied()
            .filter(|name| !collected.contains_key(name))
            .collect();
        if !missing.is_empty() {
            return Err(format!(
                "压缩包/目录里缺少向量模型文件：{}。需要 {}",
                missing.join("、"),
                required.join(" / ")
            ));
        }

        let staging = self
            .cache_dir
            .join(format!(".import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&staging);
        std::fs::create_dir_all(&staging)
            .map_err(|error| format!("建不了导入临时目录：{error}"))?;
        for (name, bytes) in &collected {
            if let Err(error) = std::fs::write(staging.join(name), bytes) {
                let _ = std::fs::remove_dir_all(&staging);
                return Err(format!("写入临时模型文件 {name} 失败：{error}"));
            }
        }
        for name in &required {
            let from = staging.join(name);
            let to = dir.join(name);
            if to.exists() {
                let _ = std::fs::remove_file(&to);
            }
            if let Err(error) = std::fs::rename(&from, &to) {
                let _ = std::fs::remove_dir_all(&staging);
                return Err(format!("落盘模型文件 {name} 失败：{error}"));
            }
        }
        let _ = std::fs::remove_dir_all(&staging);

        self.set_local_state(LoadedModel::NotLoaded);
        self.clear_cache();
        // 导入文件已齐备，尽力加载；即便加载报错（例如假测试文件），文件也已导入完成。
        match load_local_onnx(&self.cache_dir) {
            Ok(model) => {
                self.set_local_state(LoadedModel::Ready(Arc::new(Mutex::new(model))));
            }
            Err(detail) => {
                self.set_local_state(LoadedModel::Failed(detail));
            }
        }
        Ok(required.into_iter().map(str::to_owned).collect())
    }

    /// 测试本地或远程词嵌入模型连通性并返回维度与耗时。
    pub fn test_embedding(
        &self,
        source: &str,
        provider_id: Option<&str>,
        model: Option<&str>,
    ) -> EmbeddingTestResult {
        let started = Instant::now();
        let source = source.trim().to_ascii_lowercase();
        if source != "remote" {
            let outcome = self.embed_local_only(&["query: hello".to_owned()]);
            let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
            return match outcome {
                Ok(vectors) => {
                    let dim = vectors.first().map(Vec::len);
                    EmbeddingTestResult {
                        ok: true,
                        message: format!(
                            "本地向量模型（{LOCAL_EMBEDDING_MODEL_ID}）可用（{} 维）",
                            dim.unwrap_or(LOCAL_EMBEDDING_DIM)
                        ),
                        latency_ms,
                        dim,
                    }
                }
                Err(reason) => EmbeddingTestResult {
                    ok: false,
                    message: reason,
                    latency_ms,
                    dim: None,
                },
            };
        }

        let current = self.current_config();
        let pid = provider_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(current.provider_id);
        let mid = model
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(current.model);
        let (Some(pid), Some(mid)) = (pid, mid) else {
            return EmbeddingTestResult {
                ok: false,
                message: "请先选择服务商并填写词嵌入模型 ID".to_owned(),
                latency_ms: 0,
                dim: None,
            };
        };

        let store = JsonFileStore::from_env();
        let registry = match ProviderRegistry::load(&store) {
            Ok(registry) => registry,
            Err(reason) => {
                return EmbeddingTestResult {
                    ok: false,
                    message: reason,
                    latency_ms: 0,
                    dim: None,
                };
            }
        };
        let Some(provider) = registry.providers().iter().find(|p| p.id == pid) else {
            return EmbeddingTestResult {
                ok: false,
                message: format!("服务商 `{pid}` 不存在"),
                latency_ms: 0,
                dim: None,
            };
        };
        let headers = provider.merged_headers();
        let res = rein_model_openai::embed_texts(
            &provider.base_url,
            &provider.api_key,
            &mid,
            &["hello".to_owned()],
            &headers,
        );
        let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let key = format!("{pid}::{mid}");
        match res {
            Ok(vectors) => {
                let dim = vectors.first().map(Vec::len).unwrap_or(0);
                let mut rt = self
                    .remote_runtime
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                rt.key = Some(key);
                rt.dim = dim;
                rt.last_error = None;
                EmbeddingTestResult {
                    ok: true,
                    message: format!("词嵌入接口可用（{dim} 维）"),
                    latency_ms,
                    dim: Some(dim),
                }
            }
            Err(reason) => {
                let mut rt = self
                    .remote_runtime
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                rt.key = Some(key);
                rt.last_error = Some(reason.clone());
                EmbeddingTestResult {
                    ok: false,
                    message: reason,
                    latency_ms,
                    dim: None,
                }
            }
        }
    }

    /// 预热并重建指定文档列表的向量缓存（切换模型后可手动触发）。
    pub fn rebuild_cache(&self, docs: &[String]) -> Result<usize, String> {
        self.clear_cache();
        if docs.is_empty() {
            return Ok(0);
        }
        let cfg = self.current_config();
        let refs: Vec<&str> = docs.iter().map(String::as_str).collect();
        if cfg.source == "remote" {
            let _ = self.try_remote_batch(&cfg, "rebuild", &refs)?;
            return Ok(docs.len());
        }
        let _ = self.try_local_onnx_batch("rebuild", &refs)?;
        Ok(docs.len())
    }

    /// 清空内存向量缓存（切换模型或重新导入后调用）。
    pub fn clear_cache(&self) {
        self.vector_cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }

    /// 返回当前完整状态快照（供 `GET /v1/memories/embedding` 展示）。
    #[must_use]
    pub fn status(&self, total_memory_count: usize) -> MemoryEmbeddingStatusView {
        let cfg = self.current_config();
        let cache_ready = model_cache_complete(&self.cache_dir);
        let (local_state, local_error, is_loading) = {
            let guard = self
                .local_model
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            match &*guard {
                LoadedModel::NotLoaded => ("not_loaded", None, false),
                LoadedModel::Loading => ("loading", None, true),
                LoadedModel::Ready(_) => ("ready", None, false),
                LoadedModel::Failed(msg) => ("failed", Some(msg.clone()), false),
            }
        };
        let progress = self
            .progress
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let phase = if is_loading {
            if progress.current_file.is_some() {
                "downloading"
            } else {
                "loading"
            }
        } else {
            "idle"
        };
        let cached_vectors = self
            .vector_cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len();

        let mut view = MemoryEmbeddingStatusView {
            source: cfg.source.clone(),
            active_backend: if local_state == "ready" {
                "local_onnx"
            } else {
                "local_hash_fallback"
            },
            state: local_state,
            model: LOCAL_EMBEDDING_MODEL_ID.to_owned(),
            dim: LOCAL_EMBEDDING_DIM,
            cache_dir: self.cache_dir.display().to_string(),
            cache_ready,
            phase,
            files_done: progress.files_done,
            files_total: MODEL_FILES.len(),
            downloaded_bytes: progress.downloaded_bytes,
            total_bytes: progress.total_bytes,
            overall_downloaded_bytes: progress.session_downloaded_bytes,
            overall_total_bytes: progress.session_total_bytes,
            overall_percent: download_percent(
                progress.session_downloaded_bytes,
                progress.session_total_bytes,
            ),
            current_file: progress.current_file,
            error: local_error.clone(),
            provider_id: None,
            provider_name: None,
            local_state,
            local_model: LOCAL_EMBEDDING_MODEL_ID,
            local_dim: LOCAL_EMBEDDING_DIM,
            local_error,
            total_memory_count,
            cached_vectors,
        };

        if cfg.source == "remote" {
            let pid = cfg.provider_id.clone();
            let mid = cfg.model.clone().unwrap_or_default();
            view.provider_id = pid.clone();
            view.model = mid.clone();

            let store = JsonFileStore::from_env();
            let provider_name = ProviderRegistry::load(&store).ok().and_then(|registry| {
                pid.as_deref().and_then(|id| {
                    registry
                        .providers()
                        .iter()
                        .find(|p| p.id == id)
                        .map(|p| p.name.clone())
                })
            });
            view.provider_name = provider_name.clone();

            let rt = self
                .remote_runtime
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone();
            let key_matches = pid
                .as_deref()
                .is_some_and(|id| rt.key.as_deref() == Some(format!("{id}::{mid}").as_str()));
            view.dim = if key_matches { rt.dim } else { 0 };
            if pid.is_none() || mid.is_empty() {
                view.state = "not_loaded";
                view.active_backend = "local_hash_fallback";
                view.error = None;
            } else if provider_name.is_none() {
                view.state = "failed";
                view.active_backend = "local_hash_fallback";
                view.error =
                    Some("所选服务商不存在，请重新选择记忆模型或切回本地内置模型".to_owned());
            } else if key_matches && rt.last_error.is_some() {
                view.state = "failed";
                view.active_backend = "local_hash_fallback";
                view.error = rt.last_error;
            } else {
                view.state = "ready";
                view.active_backend = "remote_api";
                view.error = None;
            }
        }
        view
    }

    fn set_local_state(&self, next: LoadedModel) {
        *self
            .local_model
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = next;
    }

    fn ready_local_model(&self) -> Option<Arc<Mutex<TextEmbedding>>> {
        let guard = self
            .local_model
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        match &*guard {
            LoadedModel::Ready(model) => Some(Arc::clone(model)),
            _ => None,
        }
    }

    /// 仅从已有本地缓存加载 ONNX 模型；缺文件直接返回 Err，绝不触发网络下载。
    fn load_cached_local_model(&self) -> Result<Arc<Mutex<TextEmbedding>>, String> {
        if let Some(model) = self.ready_local_model() {
            return Ok(model);
        }
        let _guard = self
            .init_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(model) = self.ready_local_model() {
            return Ok(model);
        }
        if !model_cache_complete(&self.cache_dir) {
            return Err(
                "本地向量模型尚未下载，请前往「AI 设置 → 记忆与画像」下载或导入".to_owned(),
            );
        }
        self.set_local_state(LoadedModel::Loading);
        match load_local_onnx(&self.cache_dir) {
            Ok(model) => {
                let arc = Arc::new(Mutex::new(model));
                self.set_local_state(LoadedModel::Ready(Arc::clone(&arc)));
                Ok(arc)
            }
            Err(detail) => {
                self.set_local_state(LoadedModel::Failed(detail.clone()));
                Err(detail)
            }
        }
    }

    fn embed_local_only(&self, prefixed: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let model = self.load_cached_local_model()?;
        let mut guard = model.lock().unwrap_or_else(PoisonError::into_inner);
        let mut vectors = guard
            .embed(prefixed, None)
            .map_err(|error| format!("本地向量推理失败：{error}"))?;
        for vector in &mut vectors {
            normalize_l2(vector);
        }
        Ok(vectors)
    }

    fn try_local_onnx_batch(&self, query: &str, docs: &[&str]) -> Result<EmbeddedBatch, String> {
        let namespace = format!("local:{LOCAL_EMBEDDING_MODEL_ID}");
        let query_prefixed = format!("query: {query}");
        let doc_prefixed: Vec<String> = docs.iter().map(|d| format!("passage: {d}")).collect();

        let (mut cached_docs, missing_indices, missing_inputs) =
            self.split_cached(&namespace, &doc_prefixed);

        let mut inputs = Vec::with_capacity(1 + missing_inputs.len());
        inputs.push(query_prefixed);
        inputs.extend(missing_inputs);

        let mut computed = self.embed_local_only(&inputs)?;
        if computed.len() != inputs.len() {
            return Err("本地向量模型返回数量不匹配".to_owned());
        }
        let query_vec = computed.remove(0);
        self.store_cached(&namespace, &doc_prefixed, &missing_indices, &computed);
        for (idx, vec) in missing_indices.into_iter().zip(computed) {
            cached_docs[idx] = Some(vec);
        }
        let doc_vecs: Vec<Vec<f32>> = cached_docs
            .into_iter()
            .map(|slot| slot.unwrap_or_default())
            .collect();
        Ok(EmbeddedBatch {
            query: query_vec,
            docs: doc_vecs,
            preinject_min_score: NEURAL_PREINJECT_MIN_SCORE,
        })
    }

    fn try_remote_batch(
        &self,
        cfg: &StoredEmbeddingConfig,
        query: &str,
        docs: &[&str],
    ) -> Result<EmbeddedBatch, String> {
        let provider_id = cfg
            .provider_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "未配置远程词嵌入服务商".to_owned())?;
        let model_id = cfg
            .model
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "未配置远程词嵌入模型 ID".to_owned())?;
        let store = JsonFileStore::from_env();
        let registry = ProviderRegistry::load(&store)?;
        let provider = registry
            .providers()
            .iter()
            .find(|p| p.id == provider_id)
            .ok_or_else(|| format!("远程词嵌入服务商 `{provider_id}` 不存在"))?;

        let namespace = format!("remote:{provider_id}:{model_id}");
        let doc_strings: Vec<String> = docs.iter().map(|d| (*d).to_owned()).collect();
        let (mut cached_docs, missing_indices, missing_inputs) =
            self.split_cached(&namespace, &doc_strings);

        let mut inputs = Vec::with_capacity(1 + missing_inputs.len());
        inputs.push(query.to_owned());
        inputs.extend(missing_inputs);

        let headers = provider.merged_headers();
        let runtime_key = format!("{provider_id}::{model_id}");
        let mut computed = match rein_model_openai::embed_texts(
            &provider.base_url,
            &provider.api_key,
            model_id,
            &inputs,
            &headers,
        ) {
            Ok(vectors) => {
                if let Some(dim) = vectors.first().map(Vec::len) {
                    let mut rt = self
                        .remote_runtime
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner);
                    rt.key = Some(runtime_key);
                    rt.dim = dim;
                    rt.last_error = None;
                }
                vectors
            }
            Err(reason) => {
                let mut rt = self
                    .remote_runtime
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                rt.key = Some(runtime_key);
                rt.last_error = Some(reason.clone());
                return Err(reason);
            }
        };

        let query_vec = computed.remove(0);
        self.store_cached(&namespace, &doc_strings, &missing_indices, &computed);
        for (idx, vec) in missing_indices.into_iter().zip(computed) {
            cached_docs[idx] = Some(vec);
        }
        let doc_vecs: Vec<Vec<f32>> = cached_docs
            .into_iter()
            .map(|slot| slot.unwrap_or_default())
            .collect();
        Ok(EmbeddedBatch {
            query: query_vec,
            docs: doc_vecs,
            preinject_min_score: NEURAL_PREINJECT_MIN_SCORE,
        })
    }

    fn split_cached(
        &self,
        namespace: &str,
        docs: &[String],
    ) -> (Vec<Option<Vec<f32>>>, Vec<usize>, Vec<String>) {
        let cache = self
            .vector_cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let mut out = vec![None; docs.len()];
        let mut missing_indices = Vec::new();
        let mut missing_inputs = Vec::new();
        for (idx, text) in docs.iter().enumerate() {
            let key = content_cache_key(namespace, text);
            if let Some(vec) = cache.get(&key) {
                out[idx] = Some(vec.clone());
            } else {
                missing_indices.push(idx);
                missing_inputs.push(text.clone());
            }
        }
        (out, missing_indices, missing_inputs)
    }

    fn store_cached(
        &self,
        namespace: &str,
        docs: &[String],
        indices: &[usize],
        vectors: &[Vec<f32>],
    ) {
        let mut cache = self
            .vector_cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if cache.len() + vectors.len() > MAX_CACHED_VECTORS {
            cache.clear();
        }
        for (idx, vec) in indices.iter().zip(vectors.iter()) {
            let key = content_cache_key(namespace, &docs[*idx]);
            cache.insert(key, vec.clone());
        }
    }
}

impl MemoryEmbedder for ServerMemoryEmbedder {
    fn embed_for_search(&self, query: &str, docs: &[&str]) -> EmbeddedBatch {
        let cfg = self.current_config();
        if cfg.source == "remote" {
            match self.try_remote_batch(&cfg, query, docs) {
                Ok(batch) => return batch,
                Err(reason) => {
                    tracing::warn!(
                        reason = %reason,
                        "远程词嵌入调用失败，本轮退回轻量本地哈希向量"
                    );
                }
            }
        } else if model_cache_complete(&self.cache_dir) || self.ready_local_model().is_some() {
            match self.try_local_onnx_batch(query, docs) {
                Ok(batch) => return batch,
                Err(reason) => {
                    tracing::warn!(
                        reason = %reason,
                        "本地 ONNX 记忆模型推理失败，本轮退回轻量本地哈希向量"
                    );
                }
            }
        }
        LocalHashEmbedder.embed_for_search(query, docs)
    }
}

/* ───────────────────── 本地模型文件管理与下载 ───────────────────── */

fn model_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join(LOCAL_EMBEDDING_MODEL_ID)
}

fn file_ready(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

fn model_cache_complete(cache_dir: &Path) -> bool {
    let dir = model_dir(cache_dir);
    MODEL_FILES
        .iter()
        .all(|(_, local)| file_ready(&dir.join(local)))
}

fn download_base_urls() -> Vec<String> {
    let configured = std::env::var("HF_ENDPOINT")
        .ok()
        .map(|endpoint| endpoint.trim().trim_end_matches('/').to_owned())
        .filter(|endpoint| !endpoint.is_empty());
    let mut bases = Vec::new();
    if let Some(endpoint) = configured {
        bases.push(endpoint);
    }
    for fallback in [DEFAULT_DOWNLOAD_BASE, FALLBACK_DOWNLOAD_BASE] {
        if !bases.iter().any(|base| base == fallback) {
            bases.push(fallback.to_owned());
        }
    }
    bases
}

fn download_percent(downloaded: u64, total: u64) -> f64 {
    if total == 0 {
        0.0
    } else {
        (downloaded as f64 / total as f64 * 100.0).min(100.0)
    }
}

fn ensure_model_files(cache_dir: &Path, progress: &Mutex<DownloadProgress>) -> Result<(), String> {
    let dir = model_dir(cache_dir);
    std::fs::create_dir_all(&dir).map_err(|error| format!("缓存目录创建失败：{error}"))?;

    let missing: Vec<(&'static str, &'static str)> = MODEL_FILES
        .into_iter()
        .filter(|(_, local)| !file_ready(&dir.join(local)))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }

    let already_done = MODEL_FILES.len().saturating_sub(missing.len());
    {
        let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
        *p = DownloadProgress {
            files_done: already_done,
            ..DownloadProgress::default()
        };
    }

    let agent = ureq::AgentBuilder::new().timeout(DOWNLOAD_TIMEOUT).build();
    let bases = download_base_urls();

    for (remote, local) in missing {
        let target = dir.join(local);
        let mut last_base = String::new();
        let mut last_error = String::new();
        let mut ok = false;

        for base in &bases {
            let url = format!("{base}/{MODEL_REPO}/resolve/main/{remote}");
            tracing::info!(base = %base, file = remote, "开始下载记忆向量模型文件");
            {
                let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
                p.current_file = Some(remote.to_owned());
                p.downloaded_bytes = 0;
                p.total_bytes = 0;
            }
            match download_file_sync(&agent, &url, &target, progress) {
                Ok(()) => {
                    let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
                    p.files_done = p.files_done.saturating_add(1);
                    ok = true;
                    break;
                }
                Err(reason) => {
                    tracing::warn!(base = %base, file = remote, error = %reason, "模型镜像下载失败");
                    last_base = base.clone();
                    last_error = reason;
                }
            }
        }

        if !ok {
            *progress.lock().unwrap_or_else(PoisonError::into_inner) = DownloadProgress::default();
            return Err(format!(
                "下载失败：文件 {remote}，镜像 {last_base}，原因 {last_error}"
            ));
        }
    }
    *progress.lock().unwrap_or_else(PoisonError::into_inner) = DownloadProgress::default();
    Ok(())
}

fn download_file_sync(
    agent: &ureq::Agent,
    url: &str,
    target: &Path,
    progress: &Mutex<DownloadProgress>,
) -> Result<(), String> {
    let response = agent
        .get(url)
        .set("user-agent", concat!("Rein/", env!("CARGO_PKG_VERSION")))
        .call()
        .map_err(|error| format!("请求失败：{error}"))?;
    let total = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    {
        let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
        if total > 0 && p.total_bytes != total {
            p.session_total_bytes = p
                .session_total_bytes
                .saturating_sub(p.total_bytes)
                .saturating_add(total);
        }
        p.total_bytes = total;
    }

    let tmp = target.with_extension("tmp");
    let write_res = (|| -> Result<(), String> {
        let file =
            std::fs::File::create(&tmp).map_err(|error| format!("创建临时文件失败：{error}"))?;
        let mut writer = std::io::BufWriter::new(file);
        let mut reader = response.into_reader();
        let mut buf = [0_u8; 64 * 1024];
        let mut downloaded = 0_u64;
        let mut reported = 0_u64;
        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|error| format!("读取响应流失败：{error}"))?;
            if n == 0 {
                break;
            }
            writer
                .write_all(&buf[..n])
                .map_err(|error| format!("写入临时文件失败：{error}"))?;
            downloaded += n as u64;
            if downloaded - reported >= PROGRESS_UPDATE_BYTES {
                let delta = downloaded - reported;
                reported = downloaded;
                let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
                p.downloaded_bytes += delta;
                p.session_downloaded_bytes += delta;
            }
        }
        writer
            .flush()
            .map_err(|error| format!("刷新临时文件失败：{error}"))?;
        drop(writer);
        if target.exists() {
            let _ = std::fs::remove_file(target);
        }
        std::fs::rename(&tmp, target).map_err(|error| format!("重命名模型文件失败：{error}"))?;
        let tail = downloaded.saturating_sub(reported);
        if tail > 0 {
            let mut p = progress.lock().unwrap_or_else(PoisonError::into_inner);
            p.downloaded_bytes += tail;
            p.session_downloaded_bytes += tail;
        }
        Ok(())
    })();

    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_res
}

fn load_local_onnx(cache_dir: &Path) -> Result<TextEmbedding, String> {
    let dir = model_dir(cache_dir);
    let read_file = |name: &str| {
        std::fs::read(dir.join(name)).map_err(|error| format!("读取 {name} 失败：{error}"))
    };
    let tokenizer_files = TokenizerFiles {
        tokenizer_file: read_file("tokenizer.json")?,
        config_file: read_file("config.json")?,
        special_tokens_map_file: read_file("special_tokens_map.json")?,
        tokenizer_config_file: read_file("tokenizer_config.json")?,
    };
    let model = UserDefinedEmbeddingModel::new(read_file("model.onnx")?, tokenizer_files)
        .with_pooling(Pooling::Mean);
    let intra_threads = std::thread::available_parallelism()
        .map(std::num::NonZeroUsize::get)
        .unwrap_or(4)
        .min(4);
    TextEmbedding::try_new_from_user_defined(
        model,
        InitOptionsUserDefined::new()
            .with_max_length(MODEL_MAX_LENGTH)
            .with_intra_threads(intra_threads),
    )
    .map_err(|error| format!("加载 ONNX 模型失败：{error}"))
}

fn collect_model_files_from_dir(
    root: &Path,
    required: &[&'static str],
    collected: &mut BTreeMap<&'static str, Vec<u8>>,
) -> Result<(), String> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        if collected.len() == required.len() {
            return Ok(());
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                pending.push(path);
                continue;
            }
            let Some(name) = path.file_name().and_then(|v| v.to_str()) else {
                continue;
            };
            let Some(slot) = required.iter().find(|want| **want == name) else {
                continue;
            };
            if collected.contains_key(slot) {
                continue;
            }
            let bytes =
                std::fs::read(&path).map_err(|error| format!("读取 {name} 失败：{error}"))?;
            if !bytes.is_empty() {
                collected.insert(slot, bytes);
            }
        }
    }
    Ok(())
}

fn collect_model_files_from_zip(
    archive_path: &Path,
    required: &[&'static str],
    collected: &mut BTreeMap<&'static str, Vec<u8>>,
) -> Result<(), String> {
    let file =
        std::fs::File::open(archive_path).map_err(|error| format!("打不开压缩包：{error}"))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| format!("无法读取压缩包（仅支持 zip）：{error}"))?;
    for index in 0..archive.len() {
        if collected.len() == required.len() {
            break;
        }
        let Ok(mut entry) = archive.by_index(index) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .enclosed_name()
            .and_then(|path| path.file_name().map(std::ffi::OsStr::to_owned))
            .and_then(|value| value.to_str().map(str::to_owned));
        let Some(name) = name else {
            continue;
        };
        let Some(slot) = required.iter().find(|want| **want == name) else {
            continue;
        };
        if collected.contains_key(slot) {
            continue;
        }
        let mut bytes = Vec::with_capacity(usize::try_from(entry.size()).unwrap_or(0));
        if std::io::copy(&mut entry, &mut bytes).is_ok() && !bytes.is_empty() {
            collected.insert(slot, bytes);
        }
    }
    Ok(())
}

fn normalize_l2(values: &mut [f32]) {
    let norm = values
        .iter()
        .map(|v| f64::from(*v) * f64::from(*v))
        .sum::<f64>()
        .sqrt();
    if norm.is_finite() && norm > f64::EPSILON {
        for slot in values.iter_mut() {
            *slot = (f64::from(*slot) / norm) as f32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rein-embedder-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_cache_falls_back_to_hash_embedder_without_downloading() {
        let dir = temp_dir("fallback");
        let embedder = ServerMemoryEmbedder::new(&dir);
        let batch = embedder.embed_for_search("荞麦过敏", &["用户对荞麦严重过敏"]);
        assert_eq!(batch.query.len(), LOCAL_EMBEDDING_DIM);
        assert_eq!(batch.docs.len(), 1);
        assert!(!model_cache_complete(&dir), "对话检索绝不能静默下载模型");
        let status = embedder.status(1);
        assert_eq!(status.local_state, "not_loaded");
        assert!(!status.cache_ready);
    }

    #[test]
    fn import_from_directory_copies_five_required_files_only() {
        let src = temp_dir("import-src");
        std::fs::create_dir_all(src.join("onnx")).unwrap();
        std::fs::write(src.join("onnx/model.onnx"), b"fake-onnx").unwrap();
        for name in [
            "tokenizer.json",
            "config.json",
            "special_tokens_map.json",
            "tokenizer_config.json",
        ] {
            std::fs::write(src.join(name), b"{}").unwrap();
        }
        std::fs::write(src.join("README.md"), b"ignore").unwrap();

        let cache = temp_dir("import-dst");
        let embedder = ServerMemoryEmbedder::new(&cache);
        let imported = embedder
            .import_local_from(&src)
            .expect("应成功导入 5 个文件");
        assert_eq!(imported.len(), 5);
        assert!(model_cache_complete(&cache));
        assert!(!model_dir(&cache).join("README.md").exists());
    }

    #[test]
    fn import_rejects_incomplete_directory_without_partial_writes() {
        let src = temp_dir("import-bad");
        std::fs::write(src.join("tokenizer.json"), b"{}").unwrap();
        let cache = temp_dir("import-bad-dst");
        let embedder = ServerMemoryEmbedder::new(&cache);
        let err = embedder
            .import_local_from(&src)
            .expect_err("缺文件必须报错");
        assert!(err.contains("model.onnx"), "{err}");
        assert!(!model_cache_complete(&cache));
    }
}
