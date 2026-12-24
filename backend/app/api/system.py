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
from app.models.entities import ChatProfile, DataSource, EmbeddingProfile, IndexJob, ScanJob, User
from app.services.chat_profiles import (
    create_chat_profile,
    delete_chat_profile,
    list_chat_profiles,
    set_default_chat_profile,
    update_chat_profile,
)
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


class ChatProfileCreate(BaseModel):
    """新建对话模型档案入参。"""

    name: str = Field(default="", max_length=100)
    provider: str = Field(default="openai-compatible", max_length=32)
    base_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=2000)
    model: str = Field(default="", max_length=160)
    temperature: float = Field(default=0.2, ge=0, le=2)
    max_tokens: int = Field(default=2048, ge=1, le=32768)
    reasoning_effort: str = Field(default="", max_length=16)
    enabled: bool = True
    is_default: bool = False


class ChatProfileUpdate(BaseModel):
    """修改对话模型档案：字段全部可选，api_key 留空不修改。"""

    name: str | None = Field(default=None, max_length=100)
    provider: str | None = Field(default=None, max_length=32)
    base_url: str | None = Field(default=None, max_length=500)
    api_key: str | None = Field(default=None, max_length=2000)
    model: str | None = Field(default=None, max_length=160)
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_tokens: int | None = Field(default=None, ge=1, le=32768)
    reasoning_effort: str | None = Field(default=None, max_length=16)
    enabled: bool | None = None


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
    chat_profiles = await list_chat_profiles(session)
    active_chat = next((item for item in chat_profiles if item["is_default"]), None)
    ai_info = ai_client.describe()
    if active_chat is not None:
        ai_info["chat"] = {
            "provider": active_chat["provider"],
            "model": active_chat["model"],
        }
    return {
        "ai": ai_info,
        "vector": await vector_store.health(session),
        "embedding": {
            "active": active_profile,
            "profiles": profiles,
        },
        "chat_profiles": {
            "active": active_chat,
            "profiles": chat_profiles,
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


@router.get("/system/chat-profiles")
async def get_chat_profiles(
    _: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """列出脱敏后的对话模型档案（登录用户可读，供对话页下拉选择）。"""
    return await list_chat_profiles(session)


@router.post("/system/chat-profiles")
async def add_chat_profile(
    body: ChatProfileCreate,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """新建对话模型档案（管理员）。"""
    try:
        profile = await create_chat_profile(
            session,
            name=body.name,
            provider=body.provider,
            base_url=body.base_url,
            api_key=body.api_key,
            model=body.model,
            temperature=body.temperature,
            max_tokens=body.max_tokens,
            reasoning_effort=body.reasoning_effort,
            enabled=body.enabled,
            is_default=body.is_default,
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    from app.services.chat_profiles import profile_public

    return {**profile_public(profile), "message": "对话模型档案已创建"}


@router.patch("/system/chat-profiles/{profile_id}")
async def edit_chat_profile(
    profile_id: uuid.UUID,
    body: ChatProfileUpdate,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """修改对话模型档案（管理员）。"""
    profile = await session.get(ChatProfile, profile_id)
    if profile is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "对话模型档案不存在")
    try:
        updated = await update_chat_profile(
            session,
            profile,
            **body.model_dump(exclude_unset=True),
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    from app.services.chat_profiles import profile_public

    return {**profile_public(updated), "message": "对话模型档案已更新"}


@router.delete("/system/chat-profiles/{profile_id}")
async def remove_chat_profile(
    profile_id: uuid.UUID,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """删除非默认对话模型档案（管理员）。"""
    profile = await session.get(ChatProfile, profile_id)
    if profile is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "对话模型档案不存在")
    try:
        await delete_chat_profile(session, profile)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"status": "deleted", "message": "对话模型档案已删除"}


@router.post("/system/chat-profiles/{profile_id}/default")
async def make_default_chat_profile(
    profile_id: uuid.UUID,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """将指定对话模型档案设为默认（管理员）。"""
    profile = await session.get(ChatProfile, profile_id)
    if profile is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "对话模型档案不存在")
    try:
        updated = await set_default_chat_profile(session, profile)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    from app.services.chat_profiles import profile_public

    return {**profile_public(updated), "message": "已设为默认对话模型"}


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
