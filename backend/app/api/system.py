"""系统状态、模型配置与工具调用接口。"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_admin
from app.core.ai_client import ai_client
from app.core.db import get_session
from app.models.entities import DataSource, IndexJob, ScanJob, User
from app.services.ingest import enqueue_reembed_all
from app.services.tools import list_tools, run_tool
from app.services.vector_store import vector_store

router = APIRouter(prefix="/api", tags=["system"])


class ToolRunRequest(BaseModel):
    """工具调用入参。"""

    args: dict = Field(default_factory=dict)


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
    return {
        "ai": ai_client.describe(),
        "vector": await vector_store.health(session),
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
    }


@router.post("/system/reembed")
async def reembed_all(
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """换 embedding 模型后，为所有缺少当前模型向量的分块重新排队嵌入。"""
    count = await enqueue_reembed_all(session)
    await session.commit()
    return {
        "queued_files": count,
        "model": ai_client.describe()["embed"]["model_key"],
        "message": f"已为 {count} 个文件排队重新嵌入" if count else "所有分块都已是当前模型向量",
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
