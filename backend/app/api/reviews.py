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
from app.services.ingest import enqueue_ingest
from app.services.file_versions import assign_versions
from app.services.review import existing_files, lock_source_inventory, summarize_suggestion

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
    review = await _load_review(session, review_id, lock=True)
    if review.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "该审核单已处理")

    batch = await session.get(UploadBatch, review.batch_id)
    if batch is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "投递批次不存在")
    await lock_source_inventory(session, batch.source_id)
    files = (
        await session.execute(
            select(FileAsset).where(
                FileAsset.batch_id == review.batch_id, FileAsset.is_deleted.is_(False)
            ).order_by(FileAsset.relative_path, FileAsset.id)
        )
    ).scalars().all()
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "批次内没有可入库的文件")

    # 扫描建议可能已过时。只在管理员勾选的文件中选择代表，同批/跨批都以内容为准。
    chosen_ids = set(body.file_ids or [])
    if chosen_ids.difference(f.id for f in files):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "选中的文件不属于该批次")
    chosen = [f for f in files if not chosen_ids or f.id in chosen_ids]
    known = await existing_files(session, batch.source_id, {f.sha256_hash for f in chosen})
    approved: list[FileAsset] = []
    duplicates = []
    for f in files:
        if chosen_ids and f.id not in chosen_ids:
            f.index_status = "SKIPPED"
            continue
        match = known.get(f.sha256_hash)
        if match is not None:
            f.index_status = "SKIPPED"
            f.error_msg = f"内容重复，已保留 {match.relative_path}"[:500]
            duplicates.append({
                "relative_path": f.relative_path, "existing_file_id": str(match.id),
                "existing_file_name": match.file_name,
                "existing_project_id": str(match.project_id) if match.project_id else None,
                "reason": "审核时确认内容相同，已跳过",
            })
            continue
        known[f.sha256_hash] = f
        approved.append(f)
    review.ai_suggestion = {**(review.ai_suggestion or {}), "duplicates": duplicates}

    # 全部重复时正常办结审核单，保留投递记录，不创建空项目。
    project = None
    if approved and body.project_id is not None:
        project = await session.get(Project, body.project_id, with_for_update=True)
        if project is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "目标项目不存在")
        if project.status == "archived":
            raise HTTPException(status.HTTP_409_CONFLICT, "目标项目已归档，不能再加入文件")
    elif approved:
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

    if project is not None:
        await assign_versions(session, project.id, approved)
        for f in approved:
            f.index_status = "PENDING"
            f.error_msg = None

    # 3) 更新审核单与批次状态
    review.status = "approved"
    review.approved_file_ids = [f.id for f in approved]
    review.created_project_id = project.id if project else None
    review.reviewed_by = user.id
    review.reviewed_at = datetime.now(UTC)
    batch.status = "approved"
    batch.updated_at = datetime.now(UTC)

    # 4) 入队索引任务：由后台 worker 逐页流式处理，接口立即返回
    # 先 flush，让上面设置的 project_id / index_status 对后续查询可见
    await session.flush()
    for f in approved:
        await enqueue_ingest(session, f)
    await session.commit()

    return {
        "project_id": str(project.id) if project else None,
        "project_name": project.name if project else None,
        "approved_count": len(approved),
        "approved_file_ids": [str(f.id) for f in approved],
        "skipped_count": len(files) - len(approved),
        "duplicate_count": len(duplicates),
        "duplicates": duplicates,
        "queued": len(approved),
    }


@router.post("/{review_id}/reject")
async def reject_review(
    review_id: uuid.UUID,
    body: RejectRequest,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """退回批次。文件不进入正式档案馆，仍保留在待审表中可后续处理。"""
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
