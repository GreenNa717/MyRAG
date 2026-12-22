"""数据库连接层。

职责：创建异步引擎与会话工厂，并对外提供 FastAPI 依赖 `get_session`。
表结构由 db/schema.sql 与 db/migrations 负责（DDL 不写在业务代码里）。

连接池参数全部来自配置，方便部署到云上托管 PostgreSQL 时按规格调整。
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import settings

# pool_pre_ping 让长时间空闲后的连接自动重连，局域网部署很常见
engine = create_async_engine(
    settings.database_url,
    echo=settings.db_echo,
    pool_pre_ping=True,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_timeout=settings.db_pool_timeout,
)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI 依赖：为每个请求提供一个会话，请求结束后自动回收。

    注意：服务层内部不 commit，由最外层 API 依据业务结果统一提交或回滚，
    避免多个 service 交错提交导致半成品数据。
    """
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
