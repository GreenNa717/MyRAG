"""文件投递与引用原文预览。

投递入口有两个：
  * 网页拖拽/选择上传（本模块）：支持大文件流式落盘与分片断点上传；
  * 数据源扫描（见 api/sources.py）：本地目录 / S3 / 外部数据库。

两条入口都会落到同一套「批次 + 文件 + 建议单」结构，保证审核台只有一种交互。
"""

from __future__ import annotations

import asyncio
import json
import shutil
import uuid
from datetime import UTC, datetime
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.db import get_session
from app.models.entities import (
    DocumentChunk,
    FileAsset,
    ReviewTask,
    UploadBatch,
    User,
)
from app.services.permissions import allowed_source_ids
from app.services.review import build_suggestion
from app.services.scanner import ScanIssue, scan_directory
from app.services.sources.registry import get_upload_source

router = APIRouter(prefix="/api", tags=["files"])

PREVIEW_LIMIT = 8000


class UploadInitRequest(BaseModel):
    """分片上传初始化入参。"""

    file_name: str = Field(min_length=1, max_length=255)
    file_size: int = Field(ge=0)
    note: str = Field(default="", max_length=1000)


class UploadCompleteRequest(BaseModel):
    """分片上传完成入参。"""

    total_chunks: int = Field(ge=1)


def _safe_name(raw: str) -> str:
    """清洗上传文件名，去掉路径分隔符，防止目录穿越。"""
    return Path(raw.replace("\\", "/")).name or "unnamed"


def _copy_limited(src, dst_path: Path, max_bytes: int) -> int:
    """把文件对象流式拷贝到磁盘，超过上限抛 ValueError。"""
    written = 0
    exceeded = False
    with dst_path.open("wb") as dst:
        while True:
            chunk = src.read(1024 * 1024)
            if not chunk:
                break
            written += len(chunk)
            if written > max_bytes:
                exceeded = True
                break
            dst.write(chunk)
    if exceeded:
        dst_path.unlink(missing_ok=True)
        raise ValueError(f"文件超过 {max_bytes // (1024 * 1024)}MB 上限")
    return written


async def _create_batch_from_dir(
    session: AsyncSession,
    user: User,
    note: str,
    batch: UploadBatch,
    batch_dir: Path,
) -> dict:
    """扫描投递目录并生成文件记录、审核建议单。"""
    files, issues = await asyncio.to_thread(
        scan_directory, settings.upload_root_path, batch_dir
    )
    if not files:
        batch.status = "rejected"
        batch.updated_at = datetime.now(UTC)
        await session.commit()
        detail = "；".join(issue.reason for issue in issues[:3])
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"没有可入库的文件（可能全是依赖目录、素材或加密包）{('：' + detail) if detail else ''}",
        )

    source = await get_upload_source(session)
    for item in files:
        session.add(
            FileAsset(
                batch_id=batch.id,
                source_type="web_upload",
                source_id=source.id,
                locator=item.locator,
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

    batch.file_count = len(files)
    scan_group = note.strip() or files[0].file_name
    suggestion = await build_suggestion(
        session, scan_group=scan_group, files=files, issues=issues
    )
    review = ReviewTask(
        batch_id=batch.id,
        submitted_by=user.id,
        user_note=note or None,
        ai_suggestion=suggestion,
        status="pending",
    )
    session.add(review)
    batch.status = "pending"
    batch.updated_at = datetime.now(UTC)
    await session.commit()
    return {
        "batch_id": str(batch.id),
        "review_id": str(review.id),
        "file_count": len(files),
        "message": "已生成审核建议单，等待管理员确认",
    }


@router.post("/files/upload", status_code=status.HTTP_201_CREATED)
async def upload_files(
    files: list[UploadFile] = File(..., description="待投递文件，支持多个，可含 zip"),
    note: str = Form(default="", description="队员的大白话说明"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """网页投递：流式保存文件 → 生成批次 → 产出建议单。

    文件保存到 upload_root（长期保留），绝不会写回任何数据源。
    """
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "没有收到文件")

    source = await get_upload_source(session)
    batch = UploadBatch(
        submitted_by=user.id,
        user_note=note or None,
        source_type="web_upload",
        source_id=source.id,
        status="reviewing",
    )
    session.add(batch)
    await session.flush()

    batch_dir = settings.upload_root_path / str(batch.id)
    batch_dir.mkdir(parents=True, exist_ok=True)
    saved = 0
    try:
        for upload in files:
            name = _safe_name(upload.filename or "unnamed")
            target = batch_dir / f"{uuid.uuid4().hex[:8]}_{name}"
            await asyncio.to_thread(
                _copy_limited, upload.file, target, settings.upload_max_bytes
            )
            saved += 1
    except ValueError as exc:
        batch.status = "rejected"
        batch.updated_at = datetime.now(UTC)
        await session.commit()
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, str(exc)) from exc

    if saved == 0:
        batch.status = "rejected"
        await session.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "上传的文件都是空的")

    return await _create_batch_from_dir(session, user, note, batch, batch_dir)


# ---------------------------------------------------------------------------
# 分片上传：支撑数 GB 大文档与断点续传
# ---------------------------------------------------------------------------

def _upload_session_dir(upload_id: uuid.UUID) -> Path:
    return settings.temp_root_path / f"upload_{upload_id}"


@router.post("/files/upload/init")
async def init_chunked_upload(
    body: UploadInitRequest,
    user: User = Depends(get_current_user),
) -> dict:
    """初始化分片上传，返回 upload_id 与建议分片大小。"""
    if body.file_size > settings.upload_max_bytes:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"文件超过 {settings.upload_max_bytes // (1024 * 1024)}MB 上限",
        )
    upload_id = uuid.uuid4()
    session_dir = _upload_session_dir(upload_id)
    session_dir.mkdir(parents=True, exist_ok=True)
    meta = {
        "file_name": _safe_name(body.file_name),
        "file_size": body.file_size,
        "note": body.note,
        "user_id": str(user.id),
        "created_at": datetime.now(UTC).isoformat(),
    }
    (session_dir / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False), encoding="utf-8"
    )
    return {"upload_id": str(upload_id), "chunk_size": settings.upload_chunk_size}


@router.put("/files/upload/{upload_id}/chunk/{index}")
async def upload_chunk(
    upload_id: uuid.UUID,
    index: int,
    request: Request,
    user: User = Depends(get_current_user),
) -> dict:
    """接收单个分片并写入临时目录。"""
    session_dir = _upload_session_dir(upload_id)
    meta_path = session_dir / "meta.json"
    if not meta_path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "上传会话不存在或已过期")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("user_id") != str(user.id) and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权操作该上传会话")

    target = session_dir / f"{index:08d}.part"
    received = 0
    with target.open("wb") as fh:
        async for chunk in request.stream():
            if not chunk:
                continue
            received += len(chunk)
            fh.write(chunk)
    return {"index": index, "received": received}


@router.post("/files/upload/{upload_id}/complete", status_code=status.HTTP_201_CREATED)
async def complete_chunked_upload(
    upload_id: uuid.UUID,
    body: UploadCompleteRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """合并分片 → 生成批次 → 扫描并生成审核单。"""
    session_dir = _upload_session_dir(upload_id)
    meta_path = session_dir / "meta.json"
    if not meta_path.exists():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "上传会话不存在或已过期")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("user_id") != str(user.id) and user.role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权操作该上传会话")

    parts = [session_dir / f"{i:08d}.part" for i in range(body.total_chunks)]
    missing = [p.name for p in parts if not p.exists()]
    if missing:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"缺少分片：{', '.join(missing[:5])}"
        )

    source = await get_upload_source(session)
    note = str(meta.get("note") or "")
    batch = UploadBatch(
        submitted_by=user.id,
        user_note=note or None,
        source_type="web_upload",
        source_id=source.id,
        status="reviewing",
    )
    session.add(batch)
    await session.flush()
    batch_dir = settings.upload_root_path / str(batch.id)
    batch_dir.mkdir(parents=True, exist_ok=True)
    file_name = _safe_name(str(meta.get("file_name") or "unnamed"))
    target = batch_dir / f"{uuid.uuid4().hex[:8]}_{file_name}"

    def _merge() -> int:
        written = 0
        with target.open("wb") as dst:
            for part in parts:
                with part.open("rb") as src:
                    while True:
                        chunk = src.read(1024 * 1024)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > settings.upload_max_bytes:
                            raise ValueError("合并后的文件超过上限")
                        dst.write(chunk)
        return written

    try:
        await asyncio.to_thread(_merge)
    except ValueError as exc:
        shutil.rmtree(session_dir, ignore_errors=True)
        batch.status = "rejected"
        await session.commit()
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, str(exc)) from exc

    shutil.rmtree(session_dir, ignore_errors=True)
    return await _create_batch_from_dir(session, user, note, batch, batch_dir)


@router.get("/chunks/{chunk_id}/preview")
async def preview_chunk(
    chunk_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """点击引用角标时拉取原文片段，并按数据源权限校验。"""
    row = (
        await session.execute(
            select(DocumentChunk, FileAsset)
            .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
            .where(DocumentChunk.id == chunk_id)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "引用片段不存在")

    chunk, file = row
    allowed = await allowed_source_ids(session, user)
    if allowed is not None and file.source_id is not None and str(file.source_id) not in allowed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权查看该片段")

    body = chunk.content.split("-" * 40, 1)[-1].strip()
    return {
        "chunk_id": str(chunk.id),
        "file_name": file.file_name,
        "relative_path": file.relative_path,
        "doc_type": chunk.doc_type,
        "language": chunk.language,
        "symbol_name": chunk.symbol_name,
        "start_line": chunk.start_line,
        "end_line": chunk.end_line,
        "page_num": chunk.page_num,
        "page_start": chunk.page_start,
        "page_end": chunk.page_end,
        "section_path": chunk.section_path,
        "chunk_level": chunk.chunk_level,
        "content": body,
    }
