"""全局配置。

所有可调参数集中在这里，通过仓库根目录的 .env 注入，代码中禁止出现硬编码
的路径、端口、模型名或密钥。新增配置项时只需在 Settings 里加字段，
并在 .env.example 补一行说明，不必改动其它模块。

配置分组：
  * 数据库：元数据库连接与连接池（可指向云上托管 PostgreSQL）；
  * 存储：上传暂存区、临时目录、扫描流式读取参数；
  * 模型：embed / chat / rerank 三套独立配置，互不绑定；
  * 向量库：默认 pgvector，保留切换后端的开关；
  * 索引：后台 worker、页级检查点与批量大小，支撑几十万页大文档；
  * 跨域与首次启动引导。
"""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import PositiveInt
from pydantic_settings import BaseSettings, SettingsConfigDict

# 仓库根目录：本文件位于 backend/app/core/config.py，向上四级即项目根
REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """从 .env 读取的运行时配置。字段名与 .env 变量名大小写不敏感对应。"""

    model_config = SettingsConfigDict(
        env_file=str(REPO_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # ---------- 数据库 ----------
    # 可以是本机 PostgreSQL，也可以是云上托管 PostgreSQL（带 sslmode 参数）
    database_url: str = "postgresql+asyncpg://postgres@127.0.0.1:5433/myrag"
    db_pool_size: int = 5
    db_max_overflow: int = 10
    db_pool_timeout: int = 30
    db_echo: bool = False

    # ---------- 鉴权 ----------
    jwt_secret: str = "dev-only-secret-change-me"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 10080  # 7 天，局域网内部使用

    # ---------- 存储 ----------
    # 兼容旧配置：默认本地数据源指向该目录，可放 NAS 挂载点 / U 盘 / 云盘目录
    nas_root: str = "./mock_nas"
    # 本地上传暂存区，长期保留
    upload_root: str = "./.local/uploads"
    # 临时文件目录：S3 大文件落地、压缩包成员抽取、分片上传合并都放这里
    temp_root: str = "./.local/tmp"
    # 单个上传文件体积上限（默认 2GB），大文档可继续调大
    upload_max_bytes: int = 2 * 1024 * 1024 * 1024
    # 分片上传的单片大小（默认 8MB）
    upload_chunk_size: PositiveInt = 8 * 1024 * 1024
    # 扫描时读取文件头部的字节数，用于预览与类型判断
    scan_head_bytes: int = 8192
    # 扫描时流式计算 sha256 的块大小
    scan_hash_chunk_bytes: int = 1024 * 1024
    # 源码文件走语法树解析的最大体积，超过则退化为按行切分
    parse_max_code_bytes: int = 50 * 1024 * 1024
    # 仅用于实际为旧版二进制 Word 的文件。留空时不启动 Java。
    tika_jar: str = ""

    # ---------- 模型 ----------
    # 旧的统一开关，作为三套配置的默认回退值
    ai_provider: str = "mock"
    # 对话、重排等允许按配置降级。向量只使用档案指定的模型。
    ai_fallback_to_mock: bool = True

    # 对话模型（问答、审核摘要、专题规划文案等）
    ai_chat_provider: str = ""          # mock | openai-compatible | ollama
    ai_chat_base_url: str = ""          # 例如 https://api.deepseek.com/v1
    ai_chat_api_key: str = ""
    ai_chat_model: str = ""
    ai_chat_temperature: float = 0.2
    ai_chat_max_tokens: int = 2048
    ai_chat_timeout: int = 120
    ai_chat_reasoning_effort: Literal["", "high", "max"] = ""

    # 真实模型 HTTP 调用的重试策略：只对 429/5xx 与网络错误生效，指数退避
    ai_max_retries: int = 3
    ai_retry_base_seconds: float = 1.0
    ai_retry_max_seconds: float = 30.0

    # 向量模型（embedding）
    ai_embed_provider: str = ""
    ai_embed_base_url: str = ""
    ai_embed_api_key: str = ""
    ai_embed_model: str = ""
    ai_embed_dim: int = 1024
    ai_embed_batch: PositiveInt = 10
    ai_embed_timeout: int = 120
    ai_embed_query_instruction: str = ""

    # 重排模型（rerank），不配置时使用轻量词面打分
    ai_rerank_provider: str = ""
    ai_rerank_base_url: str = ""
    ai_rerank_api_key: str = ""
    ai_rerank_model: str = ""
    ai_rerank_timeout: int = 60

    # ---------- 向量库 ----------
    # 默认 pg：PostgreSQL + pgvector（不可用时自动退回应用层余弦计算）
    vector_backend: str = "pg"
    vector_table_prefix: str = "chunk_vectors"
    vector_hnsw_m: int = 16
    vector_hnsw_ef_construction: int = 64
    vector_fallback_candidate_limit: PositiveInt = 512  # 流式扫描每批行数，不限制总召回范围

    # ---------- 索引与后台任务 ----------
    index_worker_enabled: bool = True
    index_worker_concurrency: int = 1
    index_worker_poll_seconds: float = 2.0
    index_heartbeat_seconds: int = 30
    index_job_max_attempts: int = 3
    # 每处理多少个解析单元（页/幻灯片/文本段）提交一次检查点
    index_page_batch: int = 16
    # 单次送入向量模型的文本条数
    index_embed_batch: int = 32
    index_coalesce_ms: int = 0
    index_billing_retry_seconds: PositiveInt = 600
    # 单次抢占最多处理的解析单元数：处理完主动让出队列并保留游标，
    # 避免几十万页的大文档长期霸占 worker、饿死其他文件；0 表示不限制
    index_units_per_claim: int = 200
    # 重嵌入任务单次抢占最多处理的分块数，同样用于公平调度
    index_embed_chunks_per_claim: int = 512
    # 数据源扫描 worker 并发数（与索引 worker 共用 INDEX_WORKER_ENABLED 总开关）
    scan_worker_concurrency: int = 1
    # 单文件最多处理多少个单元，0 表示不限制
    index_max_units_per_file: int = 0
    # 扫描件是否启用 OCR（关闭时仅标记 OCR_NEEDED）
    ocr_enabled: bool = False
    # OCR 由外部 Tesseract 命令提供，语言包可按部署环境调整
    ocr_command: str = "tesseract"
    ocr_data_path: str = ""
    ocr_psm: int = 6
    ocr_languages: str = "chi_sim+eng"
    ocr_dpi: PositiveInt = 220
    ocr_timeout: PositiveInt = 120
    ocr_max_pixels: PositiveInt = 16_000_000

    # ---------- 检索参数 ----------
    retrieval_top_k_vector: int = 20
    retrieval_top_k_keyword: int = 20
    retrieval_rrf_k: int = 60
    retrieval_rrf_weight_vector: float = 0.55
    retrieval_rrf_weight_keyword: float = 0.45
    retrieval_rerank_min_score: float = 0.35
    retrieval_final_top_n: int = 5

    # ---------- 入库与问答 ----------
    # 默认直通入库：上传或扫描完成后自动去重、归入或创建集合并入队索引；
    # 单个数据源可用 require_review 覆写；设为 true 时改为人工审核后入库。
    ingest_require_review: bool = False
    # 默认问答风格：grounded（总结归纳 + 强引用核对）或 strict_quote（严格逐字引用）
    chat_default_answer_mode: Literal["grounded", "strict_quote"] = "grounded"

    # ---------- 跨域 ----------
    # 仅放行本机与局域网私有网段的任意端口：前端换端口或另一台电脑访问时不必改代码，
    # 同时又不会对公网来源开放。生产同源部署时该正则不会命中任何外部来源。
    cors_allow_origin_regex: str = (
        r"^http://(localhost|127\.0\.0\.1"
        r"|10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
        r"|192\.168\.\d{1,3}\.\d{1,3}"
        r"|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})"
        r"(:\d{1,5})?$"
    )

    # ---------- 首次启动引导 ----------
    # 库中没有任何用户时，自动创建该管理员账号，避免装完无法登录
    bootstrap_admin_username: str = "admin"
    bootstrap_admin_password: str = "admin123"
    bootstrap_admin_display_name: str = "管理员"

    # ---------- 应用级密钥 ----------
    # 用于加密数据源凭据等敏感配置，生产环境务必替换为随机长串
    app_secret_key: str = "dev-only-app-secret-change-me"

    # ---------- 派生路径（只读属性，避免各处自行拼接） ----------
    @property
    def nas_root_path(self) -> Path:
        """默认本地数据源根目录的绝对路径。"""
        return self._abs(self.nas_root)

    @property
    def upload_root_path(self) -> Path:
        """本地上传暂存区的绝对路径。"""
        return self._abs(self.upload_root)

    @property
    def temp_root_path(self) -> Path:
        """临时文件目录的绝对路径。"""
        return self._abs(self.temp_root)

    @property
    def ai_embed_provider_resolved(self) -> str:
        """向量模型供应商：未单独配置时回退到 AI_PROVIDER。"""
        return (self.ai_embed_provider or self.ai_provider or "mock").strip()

    @property
    def ai_chat_provider_resolved(self) -> str:
        """对话模型供应商：未单独配置时回退到 AI_PROVIDER。"""
        return (self.ai_chat_provider or self.ai_provider or "mock").strip()

    @property
    def ai_rerank_provider_resolved(self) -> str:
        """重排模型供应商：未单独配置时回退到 AI_PROVIDER。"""
        return (self.ai_rerank_provider or self.ai_provider or "mock").strip()

    @property
    def embedding_model_key(self) -> str:
        """当前 embedding 模型的身份串，用于隔离不同模型/维度的向量。

        换模型或换维度后，旧向量不会被误用，系统会要求重新嵌入。
        """
        provider = self.ai_embed_provider_resolved
        model = self.ai_embed_model or ("mock-hash" if provider == "mock" else "default")
        return f"{provider}:{model}:{self.ai_embed_dim}"

    @staticmethod
    def _abs(raw: str) -> Path:
        """把配置里的相对路径统一解析成基于仓库根目录的绝对路径。"""
        p = Path(raw)
        return p if p.is_absolute() else (REPO_ROOT / p).resolve()


settings = Settings()
