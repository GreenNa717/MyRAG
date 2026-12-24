"""数据源管理：本地目录 / 网页投递 / S3 / 外部数据库的统一入口。

本地目录、对象存储与外部数据库统一登记；管理员可增删改数据源、测试连通性、触发扫描。
每个数据源可单独设置入库审核策略（继承全局 / 直通入库 / 人工审核后入库）。
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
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
    ScanJob,
    User,
)
from app.services.permissions import (
    allowed_source_ids,
    can_manage_source,
    can_scan_source,
)
from app.services.review import should_require_review
from app.services.scan_queue import (
    enqueue_scan_job,
    execute_scan,
    scan_job_public,
)
from app.services.sources.base import SourceError
from app.services.sources.registry import (
    get_adapter,
    get_source,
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
    # 入库审核策略：null 继承全局默认，true 人工审核后入库，false 直通入库
    require_review: bool | None = None


class SourceUpdate(BaseModel):
    """修改数据源入参，字段全部可选。"""

    name: str | None = Field(default=None, min_length=1, max_length=128)
    config: dict | None = None
    visibility: str | None = Field(default=None, pattern="^(public|restricted)$")
    group_strategy: str | None = Field(default=None, pattern="^(top_dir|single)$")
    enabled: bool | None = None
    require_review: bool | None = None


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
        "require_review": source.require_review,
        "require_review_effective": should_require_review(source),
        "global_require_review": bool(settings.ingest_require_review),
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
    # 附带每个数据源当前的活跃扫描任务，页面刷新后可继续显示进度
    active_jobs: dict[str, dict] = {}
    source_ids = [row.id for row in rows]
    if source_ids:
        job_rows = (
            await session.execute(
                select(ScanJob).where(
                    ScanJob.source_id.in_(source_ids),
                    ScanJob.status.in_(("pending", "running")),
                )
            )
        ).scalars().all()
        active_jobs = {str(job.source_id): scan_job_public(job) for job in job_rows}
    return [
        {**source_public(row), "active_scan_job": active_jobs.get(str(row.id))}
        for row in rows
    ]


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
        require_review=body.require_review,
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
    # 显式传 null 表示恢复「继承全局默认」，因此按字段是否出现判断而不是非空判断
    if "require_review" in body.model_fields_set:
        source.require_review = body.require_review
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
    """同步执行数据源扫描（旧接口/脚本兼容）；后台化走 enqueue_scan_job。"""
    try:
        return await execute_scan(session, source, user.id)
    except SourceError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


@router.post("/{source_id}/scan")
async def scan_source(
    source_id: uuid.UUID,
    async_mode: bool = Query(default=True, alias="async"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """触发数据源扫描。

    默认异步入队，HTTP 立即返回 job_id，由 worker 后台扫描并写进度；
    传 ?async=false 可走同步模式（脚本或小目录调试用）。
    """
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if not source.enabled:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "数据源已停用")
    if not await can_scan_source(session, user, source):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权扫描该数据源")

    if not async_mode:
        return await scan_source_impl(session, user, source)

    job, created = await enqueue_scan_job(session, source, user.id)
    return {
        "job_id": str(job.id),
        "status": job.status,
        "progress": job.progress or {},
        "created": [],
        "message": "扫描任务已提交，后台处理中" if created else "该数据源已有扫描任务在进行",
    }


@router.get("/{source_id}/scan-jobs")
async def list_source_scan_jobs(
    source_id: uuid.UUID,
    limit: int = Query(default=10, ge=1, le=50),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """查看某个数据源最近的扫描任务（含进度与结果）。"""
    source = await get_source(session, source_id)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "数据源不存在")
    if not (
        await can_scan_source(session, user, source)
        or await can_manage_source(session, user, source)
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权查看该数据源的扫描任务")
    rows = (
        await session.execute(
            select(ScanJob)
            .where(ScanJob.source_id == source_id)
            .order_by(ScanJob.created_at.desc())
            .limit(limit)
        )
    ).scalars().all()
    return [scan_job_public(job) for job in rows]


@router.get("/scan-jobs/{job_id}")
async def get_scan_job(
    job_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """查询单个扫描任务状态，供前端轮询进度。"""
    job = await session.get(ScanJob, job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "扫描任务不存在")
    if user.role != "admin" and job.created_by != user.id:
        source = await session.get(DataSource, job.source_id)
        if source is None or not (
            await can_scan_source(session, user, source)
            or await can_manage_source(session, user, source)
        ):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "无权查看该扫描任务")
    return scan_job_public(job)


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
