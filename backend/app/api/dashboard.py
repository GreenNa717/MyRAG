"""仪表盘聚合数据。

四块内容全部由现有表算出，不新增表：
  1. 资产总览：项目数、文件数、分块数、占用空间
  2. 待审队列：待批批次数量与最久等待时长
  3. 索引健康：各 index_status 的文件数，失败数单独提示
  4. 检索质量：近 7 天提问数、无答案率、平均首字延迟
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.db import get_session
from app.models.entities import (
    ChatMessage,
    ChatSession,
    DocumentChunk,
    FileAsset,
    Project,
    ReviewTask,
    User,
)

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("/summary")
async def summary(
    _: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """一次性返回仪表盘需要的全部聚合值。"""
    # 1) 资产总览
    project_total = (await session.execute(select(func.count(Project.id)))).scalar_one()
    project_by_status = dict(
        (
            await session.execute(
                select(Project.status, func.count(Project.id)).group_by(Project.status)
            )
        ).all()
    )
    file_total = (
        await session.execute(
            select(func.count(FileAsset.id)).where(FileAsset.is_deleted.is_(False))
        )
    ).scalar_one()
    storage_bytes = (
        await session.execute(
            select(func.coalesce(func.sum(FileAsset.file_size), 0)).where(
                FileAsset.is_deleted.is_(False)
            )
        )
    ).scalar_one()
    chunk_total = (await session.execute(select(func.count(DocumentChunk.id)))).scalar_one()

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
            .where(FileAsset.is_deleted.is_(False))
            .group_by(FileAsset.index_status)
        )
    ).all()
    index_status = {status: count for status, count in status_rows}

    # 4) 检索质量（近 7 天）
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
    # 没有引用的回答视为「未命中资料」，用于估算无答案率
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
    # 用 files.updated_at - created_at 近似「从登记到可检索」的耗时，
    # 不额外建任务表，避免为统计引入一套调度记录。
    indexed_7d = (
        await session.execute(
            select(func.count(FileAsset.id)).where(
                FileAsset.index_status == "READY",
                FileAsset.updated_at >= since,
                FileAsset.is_deleted.is_(False),
            )
        )
    ).scalar_one()
    avg_index_seconds = (
        await session.execute(
            select(
                func.avg(
                    func.extract("epoch", FileAsset.updated_at - FileAsset.created_at)
                )
            ).where(
                FileAsset.index_status == "READY",
                FileAsset.updated_at >= since,
                FileAsset.is_deleted.is_(False),
            )
        )
    ).scalar_one()
    failed_rows = (
        await session.execute(
            select(Project.id, Project.name, func.count(FileAsset.id))
            .join(FileAsset, FileAsset.project_id == Project.id)
            .where(FileAsset.index_status == "FAILED", FileAsset.is_deleted.is_(False))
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
            "avg_seconds": round(float(avg_index_seconds), 1) if avg_index_seconds else 0.0,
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
