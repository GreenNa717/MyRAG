"""数据源管理：本地目录 / 网页投递 / S3 / 外部数据库的统一入口。

NAS 只是本地目录数据源的一种挂载方式，不再作为特殊路径硬编码。
管理员可增删改数据源、测试连通性、触发扫描；扫描结果仍走「批次 + 审核单」。
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_admin
from app.core.config import settings
from app.core.db import get_session
from app.core.secrets import encrypt_config, mask_config
from app.models.entities import (
    DataSource,
    DataSourceAcl,
    FileAsset,
    ReviewTask,
    UploadBatch,
    User,
)
from app.services.permissions import (
    allowed_source_ids,
    can_manage_source,
    can_scan_source,
)
from app.services.review import build_suggestion
from app.services.sources.base import SourceError
from app.services.sources.registry import (
    get_adapter,
    get_source,
    scan_source_type,
)

router = APIRouter(prefix="/api/sources", tags=["sources"])

# 可在管理页创建的数据源类型（upload 是内置源，不允许重复创建）
CREATABLE_KINDS = {"local", "s3", "database"}


class SourceCreate(BaseModel):
    """新建数据源入参。"""

    name: str = Field(min_length=1, max_length=128)
    kind: str = Field(pattern="^(local|s3|database)$")
    config: dict = Field(default_factory=dict)
    visibility: str = Field(default="public", pattern="^(public|restricted)$")
    group_strategy: str = Field(default="top_dir", pattern="^(top_dir|single)$")
    enabled: bool = True


class SourceUpdate(BaseModel):
    """修改数据源入参，字段全部可选。"""

    name: str | None = Field(default=None, min_length=1, max_length=128)
    config: dict | None = None
    visibility: str | None = Field(default=None, pattern="^(public|restricted)$")
    group_strategy: str | None = Field(default=None, pattern="^(top_dir|single)$")
    enabled: bool | None = None


class AclItem(BaseModel):
    """单条数据源授权。"""

    user_id: uuid.UUID
    can_scan: bool = False
    can_manage: bool = False


class AclPayload(BaseModel):
    items: list[AclItem] = Field(default_factory=list)


def source_public(source: DataSource) -> dict:
    """数据源对外结构：配置里的密钥字段永远脱敏。"""
    return {
        "id": str(source.id),
        "name": source.name,
        "kind": source.kind,
        "config": mask_config(source.config or {}),
        "visibility": source.visibility,
        "enabled": source.enabled,
        "builtin": source.builtin,
        "group_strategy": source.group_strategy,
        "status": source.status,
        "last_scan_at": source.last_scan_at.isoformat() if source.last_scan_at else None,
        "last_error": source.last_error,
        "created_at": source.created_at.isoformat() if source.created_at else None,
        "updated_at": source.updated_at.isoformat() if source.updated_at else None,
    }


@router.get("")
async def list_sources(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """列出当前用户可见的数据源。管理员可见全部，成员只看可读数据源。"""
    stmt = select(DataSource).order_by(DataSource.builtin.desc(), DataSource.created_at)
    if user.role != "admin":
        allowed = await allowed_source_ids(session, user)
        if not allowed:
            return []
        stmt = stmt.where(DataSource.id.in_([uuid.UUID(x) for x in allowed]))
    rows = (await session.execute(stmt)).scalars().all()
    return [source_public(row) for row in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_source(
    body: SourceCreate,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """新建数据源（管理员）。敏感字段加密后存储。"""
    if body.kind not in CREATABLE_KINDS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "不支持的数据源类型")
    source = DataSource(
        name=body.name,
        kind=body.kind,
        config=encrypt_config(body.config or {}),
        visibility=body.visibility,
        enabled=body.enabled,
        builtin=False,
        group_strategy=body.group_strategy,
        status="ready",
        created_by=user.id,
    )
    session.add(source)
    await session.commit()
    await session.refresh(source)
    return source_public(source)


@router.patch("/{source_id}")
async def update_source(
    source_id: uuid.UUID,
    body: SourceUpdate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """修改数据源。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if not await can_manage_source(session, user, source):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权修改该数据源")

    if body.name is not None:
        source.name = body.name
    if body.visibility is not None:
        source.visibility = body.visibility
    if body.group_strategy is not None:
        source.group_strategy = body.group_strategy
    if body.enabled is not None:
        source.enabled = body.enabled
    if body.config is not None:
        merged = dict(source.config or {})
        for key, value in body.config.items():
            # 前端回传的脱敏占位符不覆盖真实密钥
            if value == "******":
                continue
            merged[key] = value
        source.config = encrypt_config(merged)
    source.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(source)
    return source_public(source)


@router.delete("/{source_id}")
async def delete_source(
    source_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """删除数据源；已有文件时改为停用，避免历史资料失去定位。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if source.builtin:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "内置数据源不能删除")
    if not await can_manage_source(session, user, source):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权删除该数据源")

    file_count = (
        await session.execute(
            select(func.count(FileAsset.id)).where(FileAsset.source_id == source.id)
        )
    ).scalar_one()
    if file_count > 0:
        source.enabled = False
        source.status = "disabled"
        source.updated_at = datetime.now(UTC)
        await session.commit()
        return {"status": "disabled", "message": f"该数据源下还有 {file_count} 个文件，已停用而非删除"}

    await session.delete(source)
    await session.commit()
    return {"status": "deleted", "message": "数据源已删除"}


@router.post("/{source_id}/test")
async def test_source(
    source_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """测试数据源连通性并记录状态。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if not (await can_manage_source(session, user, source) or await can_scan_source(session, user, source)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权测试该数据源")
    adapter = await get_adapter(source)
    result = await adapter.check()
    source.status = "ready" if result.get("ok") else "error"
    source.last_error = None if result.get("ok") else str(result.get("message") or "")[:500]
    source.updated_at = datetime.now(UTC)
    await session.commit()
    return {**result, "source": source_public(source)}


@router.get("/{source_id}/groups")
async def list_source_groups(
    source_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """预览数据源下的扫描分组。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if not (await can_scan_source(session, user, source) or await can_manage_source(session, user, source)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权查看该数据源分组")
    adapter = await get_adapter(source)
    try:
        groups = await adapter.list_groups()
    except SourceError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return [{"key": g.key, "name": g.name} for g in groups]


async def scan_source_impl(
    session: AsyncSession, user: User, source: DataSource
) -> dict:
    """执行数据源扫描：生成批次与审核单（幂等：同分组有待审单则跳过）。"""
    adapter = await get_adapter(source)
    try:
        groups = await adapter.list_groups()
    except SourceError as exc:
        source.status = "error"
        source.last_error = str(exc)[:500]
        source.updated_at = datetime.now(UTC)
        await session.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if not groups:
        source.last_scan_at = datetime.now(UTC)
        source.status = "ready"
        await session.commit()
        return {"created": [], "message": "该数据源下没有可扫描的分组"}

    pending_paths = set(
        (
            await session.execute(
                select(UploadBatch.origin_path).where(
                    UploadBatch.source_id == source.id,
                    UploadBatch.status.in_(("pending", "reviewing")),
                )
            )
        ).scalars().all()
    )

    created: list[dict] = []
    source_type = scan_source_type(source.kind)
    for group in groups:
        origin = group.key or group.name
        if origin in pending_paths:
            continue
        try:
            files, issues = await adapter.scan_group(group)
        except SourceError as exc:
            source.status = "error"
            source.last_error = str(exc)[:500]
            await session.commit()
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        if not files:
            continue

        batch = UploadBatch(
            submitted_by=user.id,
            source_type=source_type,
            source_id=source.id,
            origin_path=origin,
            status="reviewing",
            file_count=len(files),
        )
        session.add(batch)
        await session.flush()

        for item in files:
            session.add(
                FileAsset(
                    batch_id=batch.id,
                    source_type=source_type,
                    source_id=source.id,
                    locator=item.locator,
                    relative_path=item.relative_path,
                    file_name=item.file_name,
                    file_ext=item.file_ext,
                    doc_type=item.doc_type,
                    language=item.language,
                    sha256_hash=item.sha256,
                    file_size=item.file_size,
                    mtime=item.mtime,
                    uploaded_by=user.id,
                    index_status="PENDING",
                    content_metrics=item.metrics,
                    origin_archive=item.origin_archive,
                )
            )

        suggestion = await build_suggestion(
            session, scan_group=origin, files=files, issues=issues
        )
        review = ReviewTask(
            batch_id=batch.id,
            submitted_by=user.id,
            ai_suggestion=suggestion,
            status="pending",
        )
        session.add(review)
        batch.status = "pending"
        created.append(
            {
                "batch_id": str(batch.id),
                "origin_path": origin,
                "file_count": len(files),
                "issue_count": len(issues),
            }
        )

    source.last_scan_at = datetime.now(UTC)
    source.status = "ready"
    source.last_error = None
    source.updated_at = datetime.now(UTC)
    await session.commit()
    return {
        "created": created,
        "message": f"生成 {len(created)} 条待审批次" if created else "没有新增待审批次",
    }


@router.post("/{source_id}/scan")
async def scan_source(
    source_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """触发数据源扫描。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if not source.enabled:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "数据源已停用")
    if not await can_scan_source(session, user, source):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权扫描该数据源")
    return await scan_source_impl(session, user, source)


@router.get("/{source_id}/acl")
async def get_source_acl(
    source_id: uuid.UUID,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """查看数据源授权列表（管理员）。"""
    rows = (
        await session.execute(
            select(DataSourceAcl).where(DataSourceAcl.source_id == source_id)
        )
    ).scalars().all()
    return [
        {
            "user_id": str(row.user_id),
            "can_scan": row.can_scan,
            "can_manage": row.can_manage,
        }
        for row in rows
    ]


@router.put("/{source_id}/acl")
async def set_source_acl(
    source_id: uuid.UUID,
    body: AclPayload,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """整体替换数据源授权（管理员）。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    await session.execute(delete(DataSourceAcl).where(DataSourceAcl.source_id == source.id))
    for item in body.items:
        session.add(
            DataSourceAcl(
                source_id=source.id,
                user_id=item.user_id,
                can_scan=item.can_scan,
                can_manage=item.can_manage,
            )
        )
    await session.commit()
    return await get_source_acl(source_id, _, session)
