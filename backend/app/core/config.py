"""全局配置。

所有可调参数集中在这里，通过仓库根目录的 .env 注入，代码中禁止出现硬编码
的路径、端口、模型名或密钥。新增配置项时只需在 Settings 里加字段，
并在 .env.example 补一行说明，不必改动其它模块。
"""

from __future__ import annotations

from pathlib import Path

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
    database_url: str = "postgresql+asyncpg://postgres@127.0.0.1:5433/myrag"

    # ---------- 鉴权 ----------
    jwt_secret: str = "dev-only-secret-change-me"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 10080  # 7 天，局域网内部使用

    # ---------- 存储 ----------
    nas_root: str = "./mock_nas"
    upload_root: str = "./.local/uploads"

    # ---------- AI ----------
    ai_provider: str = "mock"  # mock | openai-compatible
    ai_chat_base_url: str = ""
    ai_chat_api_key: str = ""
    ai_chat_model: str = ""
    ai_embed_base_url: str = ""
    ai_embed_api_key: str = ""
    ai_embed_model: str = ""
    ai_embed_dim: int = 1024

    # ---------- 检索参数 ----------
    retrieval_top_k_vector: int = 20
    retrieval_top_k_keyword: int = 20
    retrieval_rrf_k: int = 60
    retrieval_rrf_weight_vector: float = 0.55
    retrieval_rrf_weight_keyword: float = 0.45
    retrieval_rerank_min_score: float = 0.35
    retrieval_final_top_n: int = 5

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
    bootstrap_admin_display_name: str = "队长"

    # ---------- 派生路径（只读属性，避免各处自行拼接） ----------
    @property
    def nas_root_path(self) -> Path:
        """NAS 归档根目录的绝对路径。"""
        return self._abs(self.nas_root)

    @property
    def upload_root_path(self) -> Path:
        """网页投递暂存区的绝对路径。"""
        return self._abs(self.upload_root)

    @staticmethod
    def _abs(raw: str) -> Path:
        """把配置里的相对路径统一解析成基于仓库根目录的绝对路径。"""
        p = Path(raw)
        return p if p.is_absolute() else (REPO_ROOT / p).resolve()


settings = Settings()
