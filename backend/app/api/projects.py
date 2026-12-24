"""知识库：集合卡片查询、详情、手工建集合、归档锁定。"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, require_admin
from app.core.config import settings
from app.core.db import get_session
from app.models.entities import FileAsset, IndexJob, Project, ProjectMember, User
from app.services.file_links import related_files
from app.services.file_versions import latest_version, source_scope, version_group
from app.services.ingest import enqueue_project_ingest
from app.services.permissions import allowed_source_ids, project_scope
from app.services.project_evidence import comparable_project

router = APIRouter(prefix="/api/projects", tags=["projects"])


class CreateProjectRequest(BaseModel):
    """管理员手工建集合。AI 自动建集合走入库批准流程，不经过这里。"""

    name: str = Field(min_length=1, max_length=255)
    competition: str | None = None
    year: int | None = None
    track: str | None = None
    summary: str | None = None
    tags: list[str] = Field(default_factory=list)
    status: str = Field(default="draft", pattern="^(pending_review|draft|archived)$")


class UpdateProjectRequest(BaseModel):
    """集合字段微调。已归档集合不允许修改。"""

    name: str | None = None
    competition: str | None = None
    year: int | None = None
    track: str | None = None
    summary: str | None = None
    tags: list[str] | None = None
    status: str | None = Field(default=None, pattern="^(pending_review|draft|archived)$")


def project_public(
    p: Project,
    file_count: int = 0,
    *,
    ready_count: int = 0,
    processing_count: int = 0,
    chunks_count: int = 0,
) -> dict:
    """集合卡片的对外结构；统计字段由调用方聚合后传入，避免 N+1 查询。"""
    return {
        "id": str(p.id),
        "name": p.name,
        "competition": p.competition,
        "year": p.year,
        "track": p.track,
        "summary": p.summary,
        "tags": p.tags,
        "status": p.status,
        "source": p.source,
        "file_count": file_count,
        "ready_count": ready_count,
        "processing_count": processing_count,
        "chunks_count": chunks_count,
        "locked_at": p.locked_at.isoformat() if p.locked_at else None,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }


@router.get("")
async def list_projects(
    year: int | None = None,
    track: str | None = None,
    project_status: str | None = Query(default=None, alias="status"),
    q: str | None = None,
    limit: int = Query(default=100, ge=1, le=500),
    offset: Annotated[int, Query(ge=0)] = 0,
    comparable: bool = False,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict]:
    """集合卡片列表，支持年份 / 专题 / 状态 / 关键词筛选。"""
    # 同一批次的集合可能有相同时间戳，用主键固定分页顺序。
    allowed = await allowed_source_ids(session, user)
    conditions = [comparable_project(allowed) if comparable else project_scope(user, allowed)]
    if year is not None:
        conditions.append(Project.year == year)
    if track:
        conditions.append(Project.track == track)
    if project_status:
        conditions.append(Project.status == project_status)
    if q:
        conditions.append(Project.name.ilike(f"%{q}%"))
    stmt = (
        select(Project)
        .where(*conditions)
        .order_by(Project.year.desc().nullslast(), Project.created_at.desc(), Project.id)
    )
    projects = (await session.execute(stmt.offset(offset).limit(limit))).scalars().all()

    # 一次聚合所有集合的文件数、可检索/处理中数量与分块数，避免逐行查询
    counts: dict[uuid.UUID, tuple[int, int, int, int]] = {}
    if projects:
        rows = (
            await session.execute(
                select(
                    FileAsset.project_id,
                    func.count(FileAsset.id),
                    func.count(FileAsset.id).filter(FileAsset.index_status == "READY"),
                    func.count(FileAsset.id).filter(
                        FileAsset.index_status.in_(("PENDING", "PARSING", "EMBEDDING"))
                    ),
                    func.coalesce(func.sum(FileAsset.chunks_count), 0),
                )
                .where(
                    FileAsset.project_id.in_([p.id for p in projects]),
                    latest_version(), source_scope(allowed),
                )
                .group_by(FileAsset.project_id)
            )
        ).all()
        counts = {
            pid: (int(total or 0), int(ready or 0), int(processing or 0), int(chunks or 0))
            for pid, total, ready, processing, chunks in rows
            if pid
        }

    result = []
    for p in projects:
        total, ready, processing, chunks = counts.get(p.id, (0, 0, 0, 0))
        result.append(
            project_public(
                p,
                total,
                ready_count=ready,
                processing_count=processing,
                chunks_count=chunks,
            )
        )
    return result


@router.get("/{project_id}")
async def get_project(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """集合详情：卡片信息 + 文件清单 + 索引状态分布。"""
    allowed = await allowed_source_ids(session, user)
    project = await session.scalar(select(Project).where(Project.id == project_id, project_scope(user, allowed)))
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "集合不存在")

    # 最新批准版与当前可检索版可能不同。只取清单需要的版本，避免重复统计历史文件。
    scope = (FileAsset.project_id == project.id, FileAsset.is_deleted.is_(False),
             FileAsset.index_status != "SKIPPED", source_scope(allowed))
    chains = (select(version_group().label("chain"), func.count().label("total"),
                     func.max(FileAsset.version_no).label("last"),
                     func.max(FileAsset.version_no).filter(FileAsset.index_status == "READY").label("active"))
              .where(*scope).group_by(version_group()).subquery())
    rows = (await session.execute(
        select(FileAsset, chains.c.total, chains.c.active, chains.c.last)
        .join(chains, chains.c.chain == version_group())
        .where(*scope, (FileAsset.version_no == chains.c.last) | (FileAsset.version_no == chains.c.active))
        .order_by(FileAsset.relative_path)
    )).all()
    files = [(f, total, active) for f, total, active, last in rows if f.version_no == last]
    active_ids = {f.version_group or f.id: f.id for f, _, active, _ in rows if f.version_no == active}
    related = await related_files(session, project.id, allowed)

    # 最近一次索引任务状态，供前端展示大文档处理进度
    job_map: dict[uuid.UUID, IndexJob] = {}
    if files:
        jobs = (
            await session.execute(
                select(IndexJob)
                .join(FileAsset, FileAsset.id == IndexJob.file_id)
                .where(*scope, latest_version(), IndexJob.kind == "ingest")
                .distinct(IndexJob.file_id).order_by(IndexJob.file_id, IndexJob.created_at.desc())
            )
        ).scalars().all()
        for job in jobs:
            job_map.setdefault(job.file_id, job)

    return {
        **project_public(project, len(files)),
        "ocr_enabled": settings.ocr_enabled,
        "files": [
            {
                "id": str(f.id),
                "file_name": f.file_name,
                "relative_path": f.relative_path,
                "doc_type": f.doc_type,
                "language": f.language,
                "file_size": f.file_size,
                "index_status": f.index_status,
                "error_msg": f.error_msg,
                "content_metrics": f.content_metrics,
                "version_no": f.version_no,
                "parent_file_id": str(f.parent_file_id) if f.parent_file_id else None,
                "active_version": active,
                "version_count": total,
                "related_files": related.get(active_ids.get(f.version_group or f.id), []),
                "source_id": str(f.source_id) if f.source_id else None,
                "pages_total": f.pages_total,
                "pages_done": f.pages_done,
                "chunks_count": f.chunks_count,
                "ocr_needed": f.ocr_needed,
                "parse_engine": f.parse_engine,
                "job_status": job_map[f.id].status if f.id in job_map else None,
                "job_progress": job_map[f.id].progress if f.id in job_map else None,
                "job_error": job_map[f.id].error if f.id in job_map else None,
            }
            for f, total, active in files
        ],
    }


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    body: CreateProjectRequest,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """管理员手工建集合（AI 建议建集合走入库审核台）。"""
    project = Project(
        name=body.name,
        competition=body.competition,
        year=body.year,
        track=body.track,
        summary=body.summary,
        tags=body.tags,
        status=body.status,
        source="manual",
        owner_id=user.id,
    )
    session.add(project)
    await session.flush()
    session.add(ProjectMember(project_id=project.id, user_id=user.id, member_role="owner"))
    await session.commit()
    return project_public(project)


@router.patch("/{project_id}")
async def update_project(
    project_id: uuid.UUID,
    body: UpdateProjectRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """修改集合字段。已归档集合只读；普通成员只能改自己参与的 draft 集合。"""
    project = await session.get(Project, project_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "集合不存在")
    if project.status == "archived":
        raise HTTPException(status.HTTP_409_CONFLICT, "集合已归档锁定，不可修改")

    if user.role != "admin":
        member = (
            await session.execute(
                select(ProjectMember).where(
                    ProjectMember.project_id == project.id,
                    ProjectMember.user_id == user.id,
                )
            )
        ).scalar_one_or_none()
        if member is None:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "你不是该集合成员，无法修改")

    for field in ("name", "competition", "year", "track", "summary", "tags", "status"):
        value = getattr(body, field)
        if value is not None:
            setattr(project, field, value)
    project.updated_at = datetime.now(UTC)

    await session.commit()
    return project_public(project)


@router.post("/{project_id}/archive")
async def archive_project(
    project_id: uuid.UUID,
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """一键归档锁定。只改数据库状态，不动原始数据源上的任何文件。"""
    project = await session.get(Project, project_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "集合不存在")
    if project.status == "archived":
        return project_public(project)

    project.status = "archived"
    project.locked_by = user.id
    project.locked_at = datetime.now(UTC)
    project.updated_at = datetime.now(UTC)
    await session.commit()
    return project_public(project)


@router.post("/{project_id}/reindex")
async def reindex_project(
    project_id: uuid.UUID,
    _: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """重跑索引：把未就绪/失败的文件重新入队，由后台 worker 断点续跑。"""
    project = await session.get(Project, project_id)
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "集合不存在")

    if project.status == "archived":
        raise HTTPException(status.HTTP_409_CONFLICT, "集合已归档，不能重跑索引")
    queued = await enqueue_project_ingest(session, project.id)
    if queued:
        project.updated_at = datetime.now(UTC)
    await session.commit()

    return {
        "project_id": str(project.id),
        "project_name": project.name,
        "queued": queued,
        "message": (
            f"已重新排队 {queued} 个文件，稍后刷新即可看到结果"
            if queued
            else "没有待处理或失败的文件，无需重跑"
        ),
    }
