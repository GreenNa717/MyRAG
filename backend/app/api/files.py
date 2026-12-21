"""文件投递与引用原文预览。

投递入口有两个：
  * 网页拖拽/选择上传（本模块）
  * NAS 目录扫描（见 api/scanner.py）

两者都会落到同一套「批次 + 文件 + 建议单」结构，保证审核台只有一种交互。
"""

from __future__ import annotations

import hashlib
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.db import get_session
from app.models.entities import DocumentChunk, FileAsset, ReviewTask, UploadBatch, User
from app.services.classify import decode_text, detect_doc_type, detect_language
from app.services.review import build_suggestion
from app.services.scanner import ScanIssue, ScannedFile, scan_archive_bytes

router = APIRouter(prefix="/api", tags=["files"])

# 单个上传文件体积上限（100MB），防止误拖大镜像把暂存盘撑满
MAX_UPLOAD_BYTES = 100 * 1024 * 1024
PREVIEW_LIMIT = 8000


def _safe_name(raw: str) -> str:
    """清洗上传文件名，去掉路径分隔符，防止目录穿越。"""
    return Path(raw.replace("\\", "/")).name or "unnamed"


def _make_scanned(name: str, rel: str, raw: bytes) -> ScannedFile:
    """把上传的字节流包装成与扫描器一致的候选文件结构。"""
    text = decode_text(raw) if len(raw) <= 1024 * 1024 else ""
    return ScannedFile(
        relative_path=rel,
        file_name=name,
        file_ext=Path(name).suffix.lower(),
        doc_type=detect_doc_type(name, rel),
        language=detect_language(name),
        sha256=hashlib.sha256(raw).hexdigest(),
        file_size=len(raw),
        mtime=None,
        origin_archive=None,
        preview=text[:PREVIEW_LIMIT],
        metrics={"lines": text.count("\n") + 1, "chars": len(text)} if text else {},
    )


@router.post("/files/upload", status_code=status.HTTP_201_CREATED)
async def upload_files(
    files: list[UploadFile] = File(..., description="待投递文件，支持多个，可含 zip"),
    note: str = Form(default="", description="队员的大白话说明"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """网页投递：保存文件 → 生成批次 → 产出建议单，等待管理员审核。

    注意：文件保存到 upload_root（长期保留），绝不会写回 NAS。
    """
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "没有收到文件")

    batch = UploadBatch(
        submitted_by=user.id,
        user_note=note or None,
        source_type="web_upload",
        status="reviewing",
    )
    session.add(batch)
    await session.flush()  # 先拿到 batch.id，用于组织磁盘目录

    batch_dir = settings.upload_root_path / str(batch.id)
    batch_dir.mkdir(parents=True, exist_ok=True)

    scanned: list[ScannedFile] = []
    issues: list[ScanIssue] = []

    for upload in files:
        raw = await upload.read()
        if not raw:
            continue
        name = _safe_name(upload.filename or "unnamed")
        if len(raw) > MAX_UPLOAD_BYTES:
            issues.append(ScanIssue(name, "文件超过 100MB 上限，未入库"))
            continue

        stored = f"{uuid.uuid4().hex[:8]}_{name}"
        target = batch_dir / stored
        target.write_bytes(raw)

        rel = f"{batch.id}/{stored}"

        if Path(name).suffix.lower() == ".zip":
            # 压缩包本身不入库，只把内部文件登记为候选
            inner, inner_issues = scan_archive_bytes(raw, rel)
            scanned.extend(inner)
            issues.extend(inner_issues)
        else:
            scanned.append(_make_scanned(name, rel, raw))

    if not scanned:
        batch.status = "pending"
        await session.commit()
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "没有可入库的文件（可能全是依赖目录、素材或加密包）",
        )

    # 落库文件记录
    for item in scanned:
        session.add(
            FileAsset(
                batch_id=batch.id,
                source_type="web_upload",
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

    batch.file_count = len(scanned)

    # 生成建议单
    scan_group = note.strip() or scanned[0].file_name
    suggestion = await build_suggestion(
        session,
        scan_group=scan_group,
        files=scanned,
        issues=issues,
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

    await session.commit()

    return {
        "batch_id": str(batch.id),
        "review_id": str(review.id),
        "file_count": len(scanned),
        "message": "已生成审核建议单，等待管理员确认",
    }


@router.get("/chunks/{chunk_id}/preview")
async def preview_chunk(
    chunk_id: uuid.UUID,
    _: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """点击引用角标时拉取原文片段。返回足够定位的行号/页码信息，不做 PDF 渲染。"""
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
        "content": body,
    }
