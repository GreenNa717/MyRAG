"""FastAPI 应用入口。

只做三件事：装配路由、配置跨域、启动时补齐运行前提（目录与首个管理员）。
业务逻辑一律在 services 与 api 模块内，这里保持轻薄。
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
    strategy,
    users,
)
from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.core.security import hash_password
from app.models.entities import User

logger = logging.getLogger("myrag")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")


async def _bootstrap() -> None:
    """启动引导：确保本地目录存在，并在库中无用户时创建首个管理员。

    只在用户表为空时执行，不会覆盖已有账号或重置密码。
    """
    settings.upload_root_path.mkdir(parents=True, exist_ok=True)
    settings.nas_root_path.mkdir(parents=True, exist_ok=True)

    async with AsyncSessionLocal() as session:
        count = (await session.execute(select(func.count(User.id)))).scalar_one()
        if count > 0:
            return

        admin = User(
            username=settings.bootstrap_admin_username,
            password_hash=hash_password(settings.bootstrap_admin_password),
            display_name=settings.bootstrap_admin_display_name,
            role="admin",
            status="active",
        )
        session.add(admin)
        await session.commit()
        logger.info(
            "已创建初始管理员：%s / %s（请登录后尽快修改密码）",
            settings.bootstrap_admin_username,
            settings.bootstrap_admin_password,
        )


@asynccontextmanager
async def lifespan(_: FastAPI):
    """应用生命周期钩子。"""
    await _bootstrap()
    yield


app = FastAPI(
    title="竞赛团队 NAS 智能档案馆",
    version="0.1.0",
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
)

for module in (
    auth,
    users,
    projects,
    files,
    reviews,
    scanner,
    dashboard,
    chat,
    compare,
    strategy,
):
    app.include_router(module.router)


@app.get("/api/health")
async def health() -> dict:
    """健康检查：前端与运维脚本用它判断后端是否就绪。"""
    return {"status": "ok", "provider": settings.ai_provider}
