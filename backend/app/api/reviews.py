"""审核台：批次建议单列表、批准入库、退回。

批准是唯一让文件进入正式档案馆的通道。这里做三件事：
  1. 依管理员选择决定「新建项目」还是「挂到已有项目」；
  2. 只把被勾选的文件挂进项目，未勾选的留在批次里不入库；
  3. 提交后异步触发切分与向量化，接口本身立即返回。
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin
from app.core.db import get_session
from app.models.entities import FileAsset, Project, ProjectMember, ReviewTask, UploadBatch, User
from app.services.ingest import enqueue_project_ingest
from app.services.review import summarize_suggestion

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


async def _load_review(session: AsyncSession, review_id: uuid.UUID) -> ReviewTask:
    """取审核单，不存在直接 404。"""
    review = await session.get(ReviewTask, review_id)
    if review is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "审核单不存在")
    return review


@router.get("")
async def list_reviews(
    review_status: str | None = Query(default="pending", alias="status"),
    limit: int = Query(default=50, le=200),
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """待审核 / 已处理建议单列表。摘要直接由 ai_suggestion 压成一句话。"""
    stmt = select(ReviewTask, UploadBatch).join(
        UploadBatch, UploadBatch.id == ReviewTask.batch_id
    ).order_by(ReviewTask.created_at.desc())
    if review_status and review_status != "all":
        stmt = stmt.where(ReviewTask.status == review_status)

    rows = (await session.execute(stmt.limit(limit))).all()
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
    """批准入库。返回新建或复用的项目 id，向量化在后台异步进行。"""
    review = await _load_review(session, review_id)
    if review.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "该审核单已处理")

    batch = await session.get(UploadBatch, review.batch_id)
    files = (
        await session.execute(
            select(FileAsset).where(
                FileAsset.batch_id == review.batch_id, FileAsset.is_deleted.is_(False)
            )
        )
    ).scalars().all()
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "批次内没有可入库的文件")

    # 1) 决定目标项目
    if body.project_id is not None:
        project = await session.get(Project, body.project_id)
        if project is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "目标项目不存在")
        if project.status == "archived":
            raise HTTPException(status.HTTP_409_CONFLICT, "目标项目已归档，不能再加入文件")
    else:
        proposal = (review.ai_suggestion or {}).get("project_proposal") or {}
        override = body.project or ProjectOverride()
        project = Project(
            name=override.name or proposal.get("name") or "未命名项目",
            competition=override.competition or proposal.get("competition") or None,
            year=override.year if override.year is not None else proposal.get("year"),
            track=override.track or proposal.get("track") or None,
            summary=override.summary or proposal.get("summary") or None,
            tags=override.tags if override.tags is not None else proposal.get("tags") or [],
            status="draft",
            source="ai_generated",
            owner_id=review.submitted_by,
        )
        session.add(project)
        await session.flush()
        session.add(
            ProjectMember(
                project_id=project.id,
                user_id=review.submitted_by or user.id,
                member_role="owner",
            )
        )

    # 2) 只把勾选的文件挂进项目，其余标记为跳过，避免误入库
    chosen_ids = {str(fid) for fid in (body.file_ids or [])}
    approved: list[str] = []
    for f in files:
        if chosen_ids and str(f.id) not in chosen_ids:
            f.index_status = "SKIPPED"
            continue
        f.project_id = project.id
        f.index_status = "PENDING"
        f.error_msg = None
        approved.append(str(f.id))

    # 3) 更新审核单与批次状态
    review.status = "approved"
    review.approved_file_ids = [uuid.UUID(fid) for fid in approved]
    review.created_project_id = project.id
    review.reviewed_by = user.id
    review.reviewed_at = datetime.now(UTC)
    if batch:
        batch.status = "approved"
        batch.updated_at = datetime.now(UTC)

    # 4) 入队索引任务：由后台 worker 逐页流式处理，接口立即返回
    # 先 flush，让上面设置的 project_id / index_status 对后续查询可见
    await session.flush()
    queued = await enqueue_project_ingest(session, project.id)
    await session.commit()

    return {
        "project_id": str(project.id),
        "project_name": project.name,
        "approved_count": len(approved),
        "skipped_count": len(files) - len(approved),
        "queued": queued,
    }


@router.post("/{review_id}/reject")
async def reject_review(
    review_id: uuid.UUID,
    body: RejectRequest,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """退回批次。文件不进入正式档案馆，仍保留在待审表中可后续处理。"""
    review = await _load_review(session, review_id)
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
