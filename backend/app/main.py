"""FastAPI 应用入口。

只做三件事：装配路由、配置跨域、启动时补齐运行前提（目录、首个管理员、内置数据源、
后台索引 worker）。业务逻辑一律在 services 与 api 模块内，这里保持轻薄。
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, select

from app.api import (
    auth,
    chat,
    compare,
    dashboard,
    files,
    projects,
    reviews,
    scanner,
    sources,
    strategy,
    system,
    users,
)
from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.core.security import hash_password
from app.models.entities import User
from app.services.chat_profiles import sync_env_profile as sync_chat_profile
from app.services.embedding_profiles import sync_env_profile
from app.services.ingest import start_workers, stop_workers
from app.services.scan_queue import start_scan_workers, stop_scan_workers
from app.services.sources.registry import dispose_all, ensure_builtin_sources
from app.services.vector_store import vector_store

logger = logging.getLogger("myrag")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


async def _bootstrap() -> None:
    """启动引导：确保本地目录存在、内置数据源存在，并在库中无用户时创建首个管理员。"""
    settings.upload_root_path.mkdir(parents=True, exist_ok=True)
    settings.temp_root_path.mkdir(parents=True, exist_ok=True)
    if not settings.nas_root_path.is_dir():
        logger.warning("默认本地数据源路径不可用，请检查目录或挂载")

    async with AsyncSessionLocal() as session:
        await ensure_builtin_sources(session)

        count = (await session.execute(select(func.count(User.id)))).scalar_one()
        if count == 0:
            admin = User(
                username=settings.bootstrap_admin_username,
                password_hash=hash_password(settings.bootstrap_admin_password),
                display_name=settings.bootstrap_admin_display_name,
                role="admin",
                status="active",
            )
            session.add(admin)
            await session.commit()
            logger.info("已创建初始管理员，请登录后尽快修改密码")

        # 同步环境变量里的向量模型配置：首次创建档案；换模型时自动后台补齐并平滑切换
        try:
            active_profile = await sync_env_profile(session)
            logger.info("当前生效向量模型：%s", active_profile.model_key)
        except Exception as exc:
            logger.warning("向量模型档案同步失败：%s", exc)

        # 同步环境变量里的对话模型为默认档案（幂等，不影响向量模型与向量数据）
        try:
            chat_profile = await sync_chat_profile(session)
            logger.info("当前默认对话模型：%s", chat_profile.model)
        except Exception as exc:
            logger.warning("对话模型档案同步失败：%s", exc)

        # 探测向量库能力（pgvector 不可用时自动退回应用层计算），按当前生效维度建表
        try:
            async with AsyncSessionLocal() as probe_session:
                active = await sync_env_profile(probe_session)
                await vector_store.ensure(probe_session, int(active.dim))
        except Exception as exc:
            logger.warning("向量库初始化探测失败：%s", exc)


@asynccontextmanager
async def lifespan(_: FastAPI):
    """应用生命周期钩子。"""
    await _bootstrap()
    await start_workers()
    await start_scan_workers()
    try:
        yield
    finally:
        await stop_workers()
        await stop_scan_workers()
        await dispose_all()


app = FastAPI(
    title="MyRAG 通用知识库",
    version="0.3.0",
    lifespan=lifespan,
)

# 局域网前端需要跨域访问后端。白名单由 .env 的正则注入：
# 默认只放行 localhost 与私有网段的任意端口，前端换端口或换机器访问都不必改代码。
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=settings.cors_allow_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Total-Count"],
)

for module in (
    auth,
    users,
    projects,
    files,
    reviews,
    scanner,
    sources,
    dashboard,
    chat,
    compare,
    strategy,
    system,
):
    app.include_router(module.router)


@app.get("/api/health")
async def health() -> dict:
    """健康检查：前端与运维脚本用它判断后端是否就绪。"""
    return {
        "status": "ok",
        "provider": settings.ai_chat_provider_resolved,
        "embedding": settings.embedding_model_key,
    }
