"""数据源适配器注册表与内置数据源引导。"""

from __future__ import annotations

import json
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.secrets import decrypt_config
from app.models.entities import DataSource
from app.services.sources.base import SourceError
from app.services.sources.database import DatabaseAdapter
from app.services.sources.local import LocalAdapter, UploadAdapter
from app.services.sources.s3 import S3Adapter

# 适配器缓存：key 为 source_id，value 为 (配置签名, 适配器实例)
_ADAPTERS: dict[str, tuple[str, Any]] = {}

# 数据源类型 → 文件/批次上的 source_type 取值
SCAN_SOURCE_TYPE: dict[str, str] = {
    "upload": "web_upload",
    "local": "local_scan",
    "s3": "s3_scan",
    "database": "db_scan",
}


def scan_source_type(kind: str) -> str:
    """把数据源类型映射成 files/upload_batches.source_type 的取值。"""
    return SCAN_SOURCE_TYPE.get(kind, "local_scan")


def _signature(source: DataSource) -> str:
    """配置签名：配置或更新时间变化时重建适配器。"""
    return json.dumps(
        [source.kind, source.config, source.group_strategy, str(source.updated_at)],
        sort_keys=True,
        ensure_ascii=False,
        default=str,
    )


def build_adapter(source: DataSource) -> Any:
    """按数据源类型构造适配器，配置中的敏感字段先解密。"""
    config = decrypt_config(source.config or {})
    config.setdefault("group_strategy", source.group_strategy)
    if source.kind == "upload":
        return UploadAdapter(config)
    if source.kind == "local":
        return LocalAdapter(config)
    if source.kind == "s3":
        return S3Adapter(config)
    if source.kind == "database":
        return DatabaseAdapter(config)
    raise SourceError(f"不支持的数据源类型：{source.kind}")


async def get_adapter(source: DataSource) -> Any:
    """取适配器（带缓存），配置变更时自动重建。"""
    key = str(source.id)
    signature = _signature(source)
    cached = _ADAPTERS.get(key)
    if cached and cached[0] == signature:
        return cached[1]
    if cached and hasattr(cached[1], "dispose"):
        try:
            await cached[1].dispose()
        except Exception:
            pass
    adapter = build_adapter(source)
    _ADAPTERS[key] = (signature, adapter)
    return adapter


async def dispose_all() -> None:
    """关闭所有适配器持有的连接（应用退出时调用）。"""
    for _, adapter in _ADAPTERS.values():
        if hasattr(adapter, "dispose"):
            try:
                await adapter.dispose()
            except Exception:
                pass
    _ADAPTERS.clear()


async def get_source(session: AsyncSession, source_id: uuid.UUID | str) -> DataSource | None:
    """按 id 取数据源。"""
    try:
        sid = source_id if isinstance(source_id, uuid.UUID) else uuid.UUID(str(source_id))
    except ValueError:
        return None
    return await session.get(DataSource, sid)


async def get_upload_source(session: AsyncSession) -> DataSource:
    """取内置的网页投递数据源，不存在则创建。"""
    row = (
        await session.execute(
            select(DataSource)
            .where(DataSource.kind == "upload", DataSource.builtin.is_(True))
            .limit(1)
        )
    ).scalar_one_or_none()
    if row is not None:
        return row
    row = DataSource(
        name="网页投递",
        kind="upload",
        config={"root": str(settings.upload_root_path)},
        visibility="public",
        enabled=True,
        builtin=True,
        group_strategy="top_dir",
        status="ready",
    )
    session.add(row)
    await session.flush()
    return row


async def ensure_builtin_sources(session: AsyncSession) -> None:
    """启动引导：确保网页投递源与默认本地归档源存在。"""
    await get_upload_source(session)
    local = (
        await session.execute(select(DataSource).where(DataSource.kind == "local").limit(1))
    ).scalar_one_or_none()
    if local is None:
        session.add(
            DataSource(
                name="默认本地归档",
                kind="local",
                config={"root": settings.nas_root},
                visibility="public",
                enabled=True,
                builtin=False,
                group_strategy="top_dir",
                status="ready",
            )
        )
    await session.commit()
