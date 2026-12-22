"""兼容入口：旧版 /api/nas/scan 路由。

NAS 现在只是「本地目录」数据源的一种挂载方式，新前端应使用 /api/sources/{id}/scan。
这里保留旧路由，自动找到默认本地数据源并执行同样的扫描逻辑，避免旧调用方报错。
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin
from app.api.sources import scan_source_impl
from app.core.db import get_session
from app.models.entities import DataSource, User

router = APIRouter(prefix="/api/nas", tags=["nas"])


@router.post("/scan")
async def scan_nas_legacy(
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """旧版 NAS 扫描入口：等价于扫描默认本地数据源。"""
    source = (
        await session.execute(
            select(DataSource)
            .where(DataSource.kind == "local", DataSource.enabled.is_(True))
            .order_by(DataSource.created_at)
            .limit(1)
        )
    ).scalar_one_or_none()
    if source is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "还没有可用的本地数据源，请先在「数据源」页面添加",
        )
    return await scan_source_impl(session, user, source)
