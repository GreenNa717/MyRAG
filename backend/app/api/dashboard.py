"""仪表盘聚合数据。

四块内容全部由现有表算出，不新增表：
  1. 资产总览：项目数、文件数、分块数、占用空间
  2. 待审队列：待批批次数量与最久等待时长
  3. 索引健康：各 index_status 的文件数，失败数单独提示
  4. 问答与引用，统计近 7 天提问数、无引用率和平均首字延迟
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.models.entities import (
    ChatMessage,
    ChatSession,
    DocumentChunk,
    FileAsset,
    IndexJob,
    Project,
    ReviewTask,
    User,
)

from app.services.file_versions import latest_version, source_scope
from app.services.permissions import allowed_source_ids, project_scope

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("/summary")
async def summary(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """一次性返回仪表盘需要的全部聚合值。"""
    # 1) 资产总览
    allowed = await allowed_source_ids(session, user)
    project_by_status = dict(
        (
            await session.execute(
                select(Project.status, func.count(Project.id)).where(project_scope(user, allowed)).group_by(Project.status)
            )
        ).all()
    )
    # 只有审核后归入项目的文件属于档案，待审、退回、未勾选的文件不占索引队列。
    project_total = sum(project_by_status.values())
    scope = source_scope(allowed)
    archived_files = (FileAsset.project_id.is_not(None), latest_version(), scope)
    file_total, storage_bytes = (await session.execute(
        select(func.count(FileAsset.id), func.sum(FileAsset.file_size)).where(*archived_files)
    )).one()
    chunk_total = await session.scalar(
        select(func.count(DocumentChunk.id)).join(FileAsset, FileAsset.id == DocumentChunk.file_id)
        .where(FileAsset.project_id.is_not(None), latest_version(ready=True), scope)
    )

    # 2) 待审队列
    pending_reviews = (
        await session.execute(
            select(func.count(ReviewTask.id)).where(ReviewTask.status == "pending")
        )
    ).scalar_one()
    oldest_pending = (
        await session.execute(
            select(func.min(ReviewTask.created_at)).where(ReviewTask.status == "pending")
        )
    ).scalar_one()
    waiting_hours = None
    if oldest_pending is not None:
        waiting_hours = round((datetime.now(UTC) - oldest_pending).total_seconds() / 3600, 1)

    # 3) 索引健康
    status_rows = (
        await session.execute(
            select(FileAsset.index_status, func.count(FileAsset.id))
            .where(*archived_files)
            .group_by(FileAsset.index_status)
        )
    ).all()
    index_status = {status: count for status, count in status_rows}

    # 4) 问答与引用（近 7 天）
    since = datetime.now(UTC) - timedelta(days=7)
    asked = (
        await session.execute(
            select(func.count(ChatMessage.id)).where(
                ChatMessage.role == "user", ChatMessage.created_at >= since
            )
        )
    ).scalar_one()
    answered = (
        await session.execute(
            select(func.count(ChatMessage.id)).where(
                ChatMessage.role == "assistant", ChatMessage.created_at >= since
            )
        )
    ).scalar_one()
    # 保留旧接口字段 no_answer_rate。空引用也包含拒答和澄清，不能据此判断回答对错。
    no_citation = (
        await session.execute(
            select(func.count(ChatMessage.id)).where(
                ChatMessage.role == "assistant",
                ChatMessage.created_at >= since,
                func.jsonb_array_length(ChatMessage.citations) == 0,
            )
        )
    ).scalar_one()
    avg_latency = (
        await session.execute(
            select(func.avg(ChatMessage.latency_ms)).where(
                ChatMessage.role == "assistant",
                ChatMessage.created_at >= since,
                ChatMessage.latency_ms.is_not(None),
            )
        )
    ).scalar_one()
    sessions_total = (await session.execute(select(func.count(ChatSession.id)))).scalar_one()

    no_answer_rate = round(no_citation / answered, 3) if answered else 0.0

    # 5) 索引耗时与失败分布（近 7 天）
    # 每个文件只计最近一次成功入库，从首次抢占算到完成，排除审核等待和模型重嵌入。
    latest = (
        select(IndexJob.file_id, func.extract("epoch", IndexJob.finished_at - IndexJob.started_at).label("seconds"))
        .join(FileAsset, FileAsset.id == IndexJob.file_id)
        .where(*archived_files, IndexJob.kind == "ingest", IndexJob.status == "done",
               IndexJob.finished_at >= since, IndexJob.started_at.is_not(None))
        .distinct(IndexJob.file_id).order_by(IndexJob.file_id, IndexJob.finished_at.desc()).subquery()
    )
    indexed_7d, avg_index_seconds = (await session.execute(
        select(func.count(latest.c.file_id), func.avg(latest.c.seconds))
    )).one()
    failed_rows = (
        await session.execute(
            select(Project.id, Project.name, func.count(FileAsset.id))
            .join(FileAsset, FileAsset.project_id == Project.id)
            .where(FileAsset.index_status == "FAILED", *archived_files)
            .group_by(Project.id, Project.name)
            .order_by(func.count(FileAsset.id).desc())
            .limit(10)
        )
    ).all()

    return {
        "assets": {
            "projects": project_total,
            "projects_by_status": {
                "draft": project_by_status.get("draft", 0),
                "archived": project_by_status.get("archived", 0),
                "pending_review": project_by_status.get("pending_review", 0),
            },
            "files": file_total,
            "chunks": chunk_total,
            "storage_bytes": int(storage_bytes or 0),
        },
        "review": {
            "pending": pending_reviews,
            "oldest_waiting_hours": waiting_hours,
        },
        "index": {
            "PENDING": index_status.get("PENDING", 0),
            "PARSING": index_status.get("PARSING", 0),
            "EMBEDDING": index_status.get("EMBEDDING", 0),
            "READY": index_status.get("READY", 0),
            "FAILED": index_status.get("FAILED", 0),
            "SKIPPED": index_status.get("SKIPPED", 0),
        },
        "indexing": {
            "indexed_7d": indexed_7d,
            "avg_seconds": round(float(avg_index_seconds or 0), 3),
            "failed_projects": [
                {"project_id": str(pid), "project_name": name, "count": count}
                for pid, name, count in failed_rows
            ],
        },
        "retrieval": {
            "asked_7d": asked,
            "answered_7d": answered,
            "no_answer_rate": no_answer_rate,
            "avg_latency_ms": int(avg_latency) if avg_latency else 0,
            "sessions": sessions_total,
        },
    }
