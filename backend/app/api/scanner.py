"""NAS 增量扫描入口。

触发方式：管理员在网页上点「扫描 NAS」。
策略：把 NAS 根目录下每个顶层文件夹视为一个候选项目，各自生成一条待审批次。
幂等：同一目录已有待审批次时跳过，避免重复点击产生一堆相同建议单。
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin
from app.core.config import settings
from app.core.db import get_session
from app.models.entities import FileAsset, ReviewTask, UploadBatch, User
from app.services.review import build_suggestion
from app.services.scanner import list_scan_groups, scan_directory

router = APIRouter(prefix="/api/nas", tags=["nas"])


@router.post("/scan")
async def scan_nas(
    user: User = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """扫描 NAS 根目录并生成待审批次。返回本次新增的批次摘要。"""
    root = settings.nas_root_path
    if not root.exists():
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"NAS 根目录不存在：{root}。请检查 .env 中的 NAS_ROOT。",
        )

    groups = await asyncio.to_thread(list_scan_groups, root)
    if not groups:
        return {"created": [], "message": "NAS 根目录下没有可扫描的子目录"}

    # 已存在待审批次的目录不再重复生成
    pending_paths = set(
        (
            await session.execute(
                select(UploadBatch.origin_path).where(
                    UploadBatch.source_type == "nas_scan",
                    UploadBatch.status.in_(("pending", "reviewing")),
                )
            )
        ).scalars().all()
    )

    created: list[dict] = []
    for group in groups:
        origin = group.name
        if origin in pending_paths:
            continue

        files, issues = await asyncio.to_thread(scan_directory, root, group)
        if not files:
            continue

        batch = UploadBatch(
            submitted_by=user.id,
            source_type="nas_scan",
            origin_path=origin,
            status="reviewing",
            file_count=len(files),
        )
        session.add(batch)
        await session.flush()

        for item in files:
            session.add(
                FileAsset(
                    batch_id=batch.id,
                    source_type="nas_scan",
                    relative_path=item.relative_path,
                    file_name=item.file_name,
                    file_ext=item.file_ext,
                    doc_type=item.doc_type,
                    language=item.language,
                    sha256_hash=item.sha256,
                    file_size=item.file_size,
                    mtime=item.mtime,
                    uploaded_by=user.id,
                    index_status="PENDING",
                    content_metrics=item.metrics,
                    origin_archive=item.origin_archive,
                )
            )

        suggestion = await build_suggestion(
            session, scan_group=origin, files=files, issues=issues
        )
        review = ReviewTask(
            batch_id=batch.id,
            submitted_by=user.id,
            ai_suggestion=suggestion,
            status="pending",
        )
        session.add(review)
        batch.status = "pending"

        created.append(
            {
                "batch_id": str(batch.id),
                "origin_path": origin,
                "file_count": len(files),
                "issue_count": len(issues),
            }
        )

    await session.commit()
    return {
        "created": created,
        "message": f"生成 {len(created)} 条待审批次" if created else "没有新增待审批次",
    }
