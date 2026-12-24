"""系统状态、模型配置与工具调用接口。"""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_admin
from app.core.ai_client import ai_client
from app.core.config import settings
from app.core.db import get_session
from app.models.entities import DataSource, EmbeddingProfile, IndexJob, ScanJob, User
from app.services.embedding_profiles import (
    coverage_stats,
    create_profile,
    enqueue_reembed_active,
    list_embedding_profiles,
    profile_public,
    request_switch,
    resolve_active_profile,
)
from app.services.tools import list_tools, run_tool
from app.services.vector_store import vector_store

router = APIRouter(prefix="/api", tags=["system"])


class ToolRunRequest(BaseModel):
    """工具调用入参。"""

    args: dict = Field(default_factory=dict)


class EmbeddingProfileCreate(BaseModel):
    """新建向量模型档案入参。"""

    name: str = Field(default="", max_length=100)
    provider: str = Field(default="openai-compatible", max_length=32)
    base_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=2000)
    model: str = Field(default="", max_length=160)
    dim: int = Field(default=1024, ge=1, le=8192)


@router.get("/system/status")
async def system_status(
    _: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """当前模型配置、向量库状态与任务队列概况。"""
    job_rows = (
        await session.execute(
            select(IndexJob.status, func.count(IndexJob.id)).group_by(IndexJob.status)
        )
    ).all()
    job_counts = {status_name: int(count) for status_name, count in job_rows}
    scan_rows = (
        await session.execute(
            select(ScanJob.status, func.count(ScanJob.id)).group_by(ScanJob.status)
        )
    ).all()
    scan_counts = {status_name: int(count) for status_name, count in scan_rows}
    source_count = (
        await session.execute(select(func.count(DataSource.id)))
    ).scalar_one()
    profiles = await list_embedding_profiles(session)
    active_profile = next((item for item in profiles if item["is_active"]), None)
    return {
        "ai": ai_client.describe(),
        "vector": await vector_store.health(session),
        "embedding": {
            "active": active_profile,
            "profiles": profiles,
        },
        "index_jobs": {
            "pending": job_counts.get("pending", 0),
            "running": job_counts.get("running", 0),
            "done": job_counts.get("done", 0),
            "failed": job_counts.get("failed", 0),
        },
        "scan_jobs": {
            "pending": scan_counts.get("pending", 0),
            "running": scan_counts.get("running", 0),
            "done": scan_counts.get("done", 0),
            "failed": scan_counts.get("failed", 0),
        },
        "sources": int(source_count),
        "ingest": {
            "require_review": bool(settings.ingest_require_review),
            "default_answer_mode": settings.chat_default_answer_mode,
        },
    }


@router.post("/system/reembed")
async def reembed_all(
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """为当前生效模型补齐缺失向量（增量；换模型建议直接走档案切换接口）。"""
    files, chunks = await enqueue_reembed_active(session)
    await session.commit()
    active = await resolve_active_profile(session)
    return {
        "queued_files": files,
        "missing_chunks": chunks,
        "model": active.model_key,
        "message": (
            f"已为 {files} 个文件（{chunks} 个分块）排队补齐向量"
            if files
            else "所有分块都已是当前模型向量"
        ),
    }


@router.get("/system/embedding-profiles")
async def get_embedding_profiles(
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """列出全部向量模型档案及覆盖率（管理员）。"""
    return await list_embedding_profiles(session)


@router.post("/system/embedding-profiles")
async def create_embedding_profile(
    body: EmbeddingProfileCreate,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """登记一个新的向量模型档案（不会自动切换）。"""
    try:
        profile = await create_profile(
            session,
            name=body.name,
            provider=body.provider,
            base_url=body.base_url,
            api_key=body.api_key,
            model=body.model,
            dim=body.dim,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    stats = await coverage_stats(session, profile.model_key)
    return {
        **profile_public(profile, stats),
        "message": "档案已创建，可点击切换在后台补齐向量",
    }


@router.post("/system/embedding-profiles/{profile_id}/switch")
async def switch_embedding_profile(
    profile_id: uuid.UUID,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """切换向量模型：历史向量完整则立即切换，否则后台补齐期间旧模型继续服务。"""
    profile = await session.get(EmbeddingProfile, profile_id)
    if profile is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "向量模型档案不存在")
    result = await request_switch(session, profile)
    target = result["profile"]
    stats = await coverage_stats(session, target.model_key)
    return {
        **profile_public(target, stats),
        "switch_status": result["status"],
        "missing_chunks": result["missing_chunks"],
        "queued_files": result["queued_files"],
        "message": result["message"],
    }


@router.get("/system/index-jobs")
async def list_index_jobs(
    job_status: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=50, le=200),
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """最近的索引任务列表（管理员）。"""
    stmt = select(IndexJob).order_by(IndexJob.created_at.desc()).limit(limit)
    if job_status and job_status != "all":
        stmt = stmt.where(IndexJob.status == job_status)
    rows = (await session.execute(stmt)).scalars().all()
    return [
        {
            "id": str(job.id),
            "file_id": str(job.file_id),
            "project_id": str(job.project_id) if job.project_id else None,
            "kind": job.kind,
            "status": job.status,
            "progress": job.progress,
            "attempts": job.attempts,
            "error": job.error,
            "created_at": job.created_at.isoformat() if job.created_at else None,
            "finished_at": job.finished_at.isoformat() if job.finished_at else None,
        }
        for job in rows
    ]


@router.get("/tools")
async def get_tools(user: User = Depends(get_current_user)) -> list[dict]:
    """列出当前用户可用的工具。"""
    return list_tools(user)


@router.post("/tools/{name}/run")
async def invoke_tool(
    name: str,
    body: ToolRunRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """调用工具，统一做权限校验与审计。"""
    try:
        result = await run_tool(session, user, name, body.args)
    except PermissionError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return result
