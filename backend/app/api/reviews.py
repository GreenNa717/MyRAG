"""入库审核台：批次建议单列表、批准入库、退回。

默认直通入库时，上传与扫描会在入库链路中自动调用同一套批准逻辑并留下已通过记录；
数据源开启人工审核后，则在这里由管理员确认：
  1. 依管理员选择决定「新建集合」还是「挂到已有集合」；
  2. 只把被勾选的文件挂进集合，未勾选的留在批次里不入库；
  3. 提交后异步触发切分与向量化，接口本身立即返回。
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin
from app.core.db import get_session
from app.models.entities import FileAsset, ReviewTask, UploadBatch, User
from app.services.review import (
    ReviewError,
    approve_review_core,
    summarize_suggestion,
)

router = APIRouter(prefix="/api/reviews", tags=["reviews"])


class ProjectOverride(BaseModel):
    """管理员在审核台上对 AI 建议的修正。"""

    name: str | None = None
    competition: str | None = None
    year: int | None = None
    track: str | None = None
    summary: str | None = None
    tags: list[str] | None = None


class ApproveRequest(BaseModel):
    """批准入参。

    file_ids 为空表示整批入库；传了子集则只入库这些文件。
    project_id 为空表示按 ai_suggestion 新建项目，否则挂到指定项目。
    """

    file_ids: list[uuid.UUID] | None = None
    project_id: uuid.UUID | None = None
    project: ProjectOverride | None = None


class RejectRequest(BaseModel):
    reason: str | None = Field(default=None, max_length=500)


async def _load_review(session: AsyncSession, review_id: uuid.UUID, *, lock: bool = False) -> ReviewTask:
    """批准和退回前锁定并重新读取状态，避免两个请求同时处理同一张审核单。"""
    review = await session.get(ReviewTask, review_id, with_for_update=lock, populate_existing=lock)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "审核单不存在")
    return review


@router.get("")
async def list_reviews(
    response: Response,
    review_status: str | None = Query(default="pending", alias="status"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """待审核 / 已处理建议单列表，支持分页并用 X-Total-Count 返回总数。"""
    conditions = []
    if review_status and review_status != "all":
        conditions.append(ReviewTask.status == review_status)
    total = int((await session.execute(
        select(func.count(ReviewTask.id)).where(*conditions)
    )).scalar_one() or 0)
    response.headers["X-Total-Count"] = str(total)
    stmt = (
        select(ReviewTask, UploadBatch)
        .join(UploadBatch, UploadBatch.id == ReviewTask.batch_id)
        .where(*conditions)
        .order_by(ReviewTask.created_at.desc())
        .offset(offset)
        .limit(limit)
    )
    rows = (await session.execute(stmt)).all()
    return [
        {
            "id": str(r.id),
            "batch_id": str(r.batch_id),
            "status": r.status,
            "source_type": b.source_type,
            "origin_path": b.origin_path,
            "user_note": r.user_note,
            "file_count": b.file_count,
            "summary": summarize_suggestion(r.ai_suggestion or {}),
            "project_proposal": (r.ai_suggestion or {}).get("project_proposal"),
            "duplicate_count": len((r.ai_suggestion or {}).get("duplicates") or []),
            "similar_count": len((r.ai_suggestion or {}).get("similar_versions") or []),
            "created_at": r.created_at.isoformat(),
        }
        for r, b in rows
    ]


@router.get("/{review_id}")
async def get_review(
    review_id: uuid.UUID,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """审核单详情：建议内容 + 批次内文件清单 + 建议单里的问题项。"""
    review = await _load_review(session, review_id)
    batch = await session.get(UploadBatch, review.batch_id)
    files = (
        await session.execute(
            select(FileAsset)
            .where(FileAsset.batch_id == review.batch_id, FileAsset.is_deleted.is_(False))
            .order_by(FileAsset.relative_path)
        )
    ).scalars().all()

    return {
        "id": str(review.id),
        "status": review.status,
        "user_note": review.user_note,
        "ai_suggestion": review.ai_suggestion,
        "batch": {
            "id": str(batch.id) if batch else None,
            "source_type": batch.source_type if batch else None,
            "origin_path": batch.origin_path if batch else None,
            "status": batch.status if batch else None,
        },
        "files": [
            {
                "id": str(f.id),
                "relative_path": f.relative_path,
                "file_name": f.file_name,
                "doc_type": f.doc_type,
                "language": f.language,
                "file_size": f.file_size,
                "index_status": f.index_status,
                "origin_archive": f.origin_archive,
            }
            for f in files
        ],
    }


@router.post("/{review_id}/approve")
async def approve_review(
    review_id: uuid.UUID,
    body: ApproveRequest,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """批准入库。返回新建或复用的集合 id，向量化在后台异步进行。"""
    try:
        return await approve_review_core(
            session,
            review_id,
            actor_id=user.id,
            file_ids=body.file_ids,
            project_id=body.project_id,
            project_override=body.project.model_dump() if body.project is not None else None,
            auto=False,
        )
    except ReviewError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc


@router.post("/{review_id}/reject")
async def reject_review(
    review_id: uuid.UUID,
    body: RejectRequest,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """退回批次。文件不进入知识库，仍保留在待审表中可后续处理。"""
    review = await _load_review(session, review_id, lock=True)
    if review.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "该审核单已处理")

    review.status = "rejected"
    review.reviewed_by = user.id
    review.reviewed_at = datetime.now(UTC)
    if body.reason:
        suggestion = dict(review.ai_suggestion or {})
        suggestion["reject_reason"] = body.reason
        review.ai_suggestion = suggestion

    batch = await session.get(UploadBatch, review.batch_id)
    if batch:
        batch.status = "rejected"
        batch.updated_at = datetime.now(UTC)

    await session.commit()
    return {"status": "rejected"}
