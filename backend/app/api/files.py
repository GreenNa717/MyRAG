"""文件上传与引用原文预览。

上传入口有两个：
  * 网页拖拽/选择上传（本模块）：支持大文件流式落盘与分片断点上传；
  * 数据源扫描（见 api/sources.py）：本地目录 / S3 / 外部数据库。

两条入口都会落到同一套「批次 + 文件 + 建议单」结构：
默认直通入库（自动去重、归入/创建集合并入队索引），
数据源开启人工审核时则生成待审建议单，由管理员在入库审核台确认。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import re
import shutil
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.db import get_session
from app.core.lexical import chunk_body
from app.models.entities import (
    DataSource,
    DocumentChunk,
    FileAsset,
    Project,
    ReviewTask,
    UploadBatch,
    User,
)
from app.services.classify import IMAGE_EXTS, LANG_BY_EXT
from app.services.permissions import allowed_source_ids, source_visible
from app.services.retrieval import SEARCHABLE_PROJECT_STATUS
from app.services.file_links import related_files
from app.services.file_versions import upload_path, version_group
from app.services.review import (
    ReviewError,
    approve_review_core,
    build_suggestion,
    resolve_upload_target,
    should_require_review,
)
from app.services.scanner import ScanIssue, scan_directory
from app.services.sources.base import SourceError
from app.services.sources.registry import get_adapter, get_upload_source

router = APIRouter(prefix="/api", tags=["files"])

PREVIEW_LIMIT = 8000

# 文件查看页：文本/源码直接展示全文（超出上限时截断并提示下载），
# 文档类文件展示索引提取的正文，PDF/图片交给浏览器原生渲染。
FILE_PREVIEW_BYTE_LIMIT = 2 * 1024 * 1024
FILE_PREVIEW_CHAR_LIMIT = 200_000
TEXT_PREVIEW_EXTS = set(LANG_BY_EXT) | {
    ".txt", ".md", ".markdown", ".tex", ".csv", ".tsv", ".log", ".html", ".htm",
    ".json", ".xml", ".yml", ".yaml", ".toml", ".ini", ".conf", ".cfg", ".properties",
}
DOCUMENT_PREVIEW_EXTS = {
    ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".rtf", ".odt", ".odp", ".ods",
}


class UploadInitRequest(BaseModel):
    """分片上传初始化入参。"""

    file_name: str = Field(min_length=1, max_length=255)
    file_size: int = Field(gt=0)
    note: str = Field(default="", max_length=1000)
    project_id: str | None = Field(default=None, description="可选：加入已有集合的 id")
    project_name: str = Field(default="", max_length=255, description="可选：新建或复用的集合名称")


class UploadCompleteRequest(BaseModel):
    """分片上传完成入参。"""

    total_chunks: int = Field(ge=1)
    sha256: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{64}$")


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


async def _resolve_target_or_error(
    session: AsyncSession,
    user: User,
    project_id: str | None,
    project_name: str,
) -> Project | None:
    """解析网页上传的目标集合，把业务错误转换为 HTTP 异常。"""
    parsed: uuid.UUID | None = None
    if project_id:
        try:
            parsed = uuid.UUID(str(project_id))
        except ValueError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "集合 id 格式不正确") from exc
    try:
        return await resolve_upload_target(
            session, user, project_id=parsed, project_name=project_name
        )
    except ReviewError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc


async def _create_batch_from_dir(
    session: AsyncSession,
    user: User,
    note: str,
    batch: UploadBatch,
    batch_dir: Path,
    *,
    target_project: Project | None = None,
    project_name: str = "",
) -> dict:
    """扫描上传目录并生成文件记录、入库建议单；默认自动批准直通入库。"""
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
        # 批次目录和随机前缀仅供物理定位，文件名恢复为用户看到的原名。
        if not item.origin_archive:
            item.file_name = upload_path(item.relative_path)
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
    # 集合归属优先级：已选目标集合 > 用户指定集合名 > 附言 > 首个文件名
    explicit_name = project_name.strip()
    scan_group = (
        target_project.name if target_project is not None
        else (explicit_name or note.strip() or files[0].file_name)
    )
    suggestion = await build_suggestion(
        session, source_id=source.id, scan_group=scan_group, files=files, issues=issues
    )
    if explicit_name and target_project is None:
        proposal = dict(suggestion.get("project_proposal") or {})
        proposal["name"] = explicit_name
        suggestion["project_proposal"] = proposal
    if target_project is not None:
        suggestion["target_project_id"] = str(target_project.id)
    require_review = should_require_review(source)
    suggestion["auto_approved"] = not require_review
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
    await session.flush()

    if require_review:
        await session.commit()
        return {
            "batch_id": str(batch.id),
            "review_id": str(review.id),
            "file_count": len(files),
            "project_id": None,
            "auto_approved": False,
            "message": "已提交审核，管理员确认后入队索引",
        }

    try:
        result = await approve_review_core(
            session,
            review.id,
            actor_id=user.id,
            project_id=target_project.id if target_project is not None else None,
            auto=True,
        )
    except ReviewError as exc:
        raise HTTPException(exc.status_code, exc.detail) from exc
    if result["approved_count"] > 0:
        message = (
            f"已入队索引：{result['approved_count']} 个文件"
            f"加入「{result['project_name'] or scan_group}」"
        )
    elif result["duplicate_count"] > 0:
        message = "文件内容已在知识库中，已自动去重跳过"
    else:
        message = "没有可入库的文件"
    result.update(
        {
            "batch_id": str(batch.id),
            "review_id": str(review.id),
            "file_count": len(files),
            "message": message,
        }
    )
    return result


@router.post("/files/upload", status_code=status.HTTP_201_CREATED)
async def upload_files(
    files: list[UploadFile] = File(..., description="待上传文件，支持多个，可含 zip"),
    note: str = Form(default="", description="可选：附言说明"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
    project_id: str | None = Form(default=None, description="可选：加入已有集合的 id"),
    project_name: str = Form(default="", description="可选：新建或复用的集合名称"),
) -> dict:
    """上传文档：流式保存文件 → 生成批次 → 直通入库或生成审核单。

    文件保存到 upload_root（长期保留），绝不会写回任何数据源。
    """
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "没有收到文件")

    # 单测/脚本直接调用时未传的可选 Form 参数会保持默认描述对象，这里统一归一化
    note = note if isinstance(note, str) else ""
    project_id = project_id if isinstance(project_id, str) else None
    project_name = project_name if isinstance(project_name, str) else ""
    target_project = await _resolve_target_or_error(session, user, project_id, project_name)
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

    return await _create_batch_from_dir(
        session,
        user,
        note,
        batch,
        batch_dir,
        target_project=target_project,
        project_name=project_name,
    )


# ---------------------------------------------------------------------------
# 分片上传：支撑数 GB 大文档与断点续传
# ---------------------------------------------------------------------------

def _upload_session_dir(upload_id: uuid.UUID) -> Path:
    return settings.temp_root_path / f"upload_{upload_id}"


def _upload_meta(session_dir: Path, user: User) -> dict:
    """校验分片会话。分片大小在初始化时固定，配置变化不影响已接收的数据。"""
    try:
        meta = json.loads((session_dir / "meta.json").read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise HTTPException(404, "上传会话不存在或已过期") from exc
    if meta.get("user_id") != str(user.id) and user.role != "admin":
        raise HTTPException(403, "无权操作该上传会话")
    meta.setdefault("chunk_size", settings.upload_chunk_size)
    return meta


def _part_size(meta: dict, index: int) -> int:
    """除末片外每片必须完整。拒绝越界编号，包括文件大小恰好整除时的空尾片。"""
    size = meta["chunk_size"]
    remaining = meta["file_size"] - index * size
    if index < 0 or remaining <= 0:
        raise HTTPException(400, "分片编号超出文件范围")
    return min(size, remaining)


def _merge_parts(session_dir: Path, meta: dict, body: UploadCompleteRequest, target: Path) -> None:
    """合并时逐片复核落盘内容，整文件校验成功后才允许生成批次。"""
    digest = hashlib.sha256()
    with target.open("xb") as dst:
        for index in range(body.total_chunks):
            part = session_dir / f"{index:08d}.part"
            expected = _part_size(meta, index)
            checksum = part.with_suffix(".sha256")
            if not part.is_file() or part.stat().st_size != expected:
                raise HTTPException(400, f"分片 {index} 缺失或长度不符，请重传")
            if not checksum.is_file():
                raise HTTPException(400, f"分片 {index} 缺少校验信息，请重传")
            saved = checksum.read_text(encoding="ascii")
            part_digest = hashlib.sha256()
            with part.open("rb") as src:
                while chunk := src.read(1024 * 1024):
                    digest.update(chunk)
                    part_digest.update(chunk)
                    dst.write(chunk)
            if part_digest.hexdigest() != saved:
                raise HTTPException(400, f"分片 {index} 校验失败，请重传")
        if dst.tell() != meta["file_size"]:
            raise HTTPException(400, "合并后的文件大小与声明不符")
        if body.sha256 and digest.hexdigest() != body.sha256.lower():
            raise HTTPException(400, "合并后的文件内容校验失败")


@router.post("/files/upload/init")
async def init_chunked_upload(
    body: UploadInitRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """初始化分片上传，返回 upload_id 与本次传输固定的分片大小。"""
    if body.file_size > settings.upload_max_bytes:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"文件超过 {settings.upload_max_bytes // (1024 * 1024)}MB 上限",
        )
    # 提前校验目标集合，避免传完几个 GB 才发现无权写入或已归档
    target_project = await _resolve_target_or_error(
        session, user, body.project_id, body.project_name
    )
    upload_id = uuid.uuid4()
    session_dir = _upload_session_dir(upload_id)
    session_dir.mkdir(parents=True, exist_ok=True)
    meta = {
        "file_name": _safe_name(body.file_name),
        "file_size": body.file_size,
        "chunk_size": settings.upload_chunk_size,
        "note": body.note,
        "project_id": str(target_project.id) if target_project is not None else "",
        "project_name": body.project_name.strip(),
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
    x_chunk_sha256: Annotated[str | None, Header()] = None,
) -> dict:
    """完整接收后再原子替换同编号旧片，断开连接或错误重传不会破坏已有分片。"""
    session_dir = _upload_session_dir(upload_id)
    meta = _upload_meta(session_dir, user)
    expected = _part_size(meta, index)
    target = session_dir / f"{index:08d}.part"
    temp = session_dir / f"{uuid.uuid4().hex}.tmp"
    digest = hashlib.sha256()
    received = 0
    try:
        with temp.open("xb") as fh:
            async for chunk in request.stream():
                received += len(chunk)
                if received > expected:
                    raise HTTPException(413, f"分片 {index} 超出预期长度")
                digest.update(chunk)
                fh.write(chunk)
        if received != expected:
            raise HTTPException(400, f"分片 {index} 长度不符，应为 {expected} 字节，收到 {received} 字节")
        if x_chunk_sha256 and x_chunk_sha256.lower() != digest.hexdigest():
            raise HTTPException(400, f"分片 {index} 传输校验失败")
        temp.replace(target)
        target.with_suffix(".sha256").write_text(digest.hexdigest(), encoding="ascii")
    finally:
        temp.unlink(missing_ok=True)
    return {"index": index, "received": received, "sha256": digest.hexdigest()}


@router.post("/files/upload/{upload_id}/complete", status_code=status.HTTP_201_CREATED)
async def complete_chunked_upload(
    upload_id: uuid.UUID,
    body: UploadCompleteRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """合并分片 → 生成批次 → 直通入库或生成审核单。"""
    session_dir = _upload_session_dir(upload_id)
    # 上传 ID 同时作为批次 ID。两个并发完成请求或响应丢失后的重试共享一个结果。
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                          {"key": f"myrag.upload.{upload_id}"})
    existing = await session.get(UploadBatch, upload_id)
    if existing and existing.submitted_by == user.id and existing.source_type == "web_upload":
        review = await session.scalar(select(ReviewTask).where(ReviewTask.batch_id == existing.id))
        if review is None:
            raise HTTPException(400, "已处理该上传，没有可入库的文件")
        auto_approved = bool((review.ai_suggestion or {}).get("auto_approved"))
        if review.status == "approved":
            ret_message = "该上传已自动入队索引" if auto_approved else "该上传已批准入库"
        elif review.status == "rejected":
            ret_message = "该上传已被退回"
        else:
            ret_message = "该上传已生成审核单"
        return {
            "batch_id": str(upload_id),
            "review_id": str(review.id),
            "file_count": existing.file_count,
            "project_id": str(review.created_project_id) if review.created_project_id else None,
            "auto_approved": auto_approved,
            "message": ret_message,
        }
    meta = _upload_meta(session_dir, user)
    chunk_size = meta["chunk_size"]
    if body.total_chunks != (meta["file_size"] + chunk_size - 1) // chunk_size:
        raise HTTPException(400, "分片总数与声明的文件大小不符")
    if meta["file_size"] > settings.upload_max_bytes:
        raise HTTPException(413, "合并后的文件超过上限")

    project_name = str(meta.get("project_name") or "")
    target_project = await _resolve_target_or_error(
        session, user, str(meta.get("project_id") or "") or None, project_name
    )
    source = await get_upload_source(session)
    note = str(meta.get("note") or "")
    batch = UploadBatch(
        id=upload_id,
        submitted_by=user.id,
        user_note=note or None,
        source_type="web_upload",
        source_id=source.id,
        status="reviewing",
    )
    batch_dir = settings.upload_root_path / str(batch.id)
    batch_dir.mkdir(parents=True, exist_ok=True)
    file_name = _safe_name(str(meta.get("file_name") or "unnamed"))
    target = batch_dir / f"{upload_id.hex[:8]}_{file_name}"
    merging = batch_dir / ".merging"
    try:
        merging.unlink(missing_ok=True)
        await asyncio.to_thread(_merge_parts, session_dir, meta, body, merging)
        merging.replace(target)
    finally:
        merging.unlink(missing_ok=True)
        if not target.exists():
            batch_dir.rmdir()
    session.add(batch)
    await session.flush()
    try:
        return await _create_batch_from_dir(
            session,
            user,
            note,
            batch,
            batch_dir,
            target_project=target_project,
            project_name=project_name,
        )
    finally:
        # 已持久化的成功或退回批次无需保留切片，数据库异常时允许重新合并。
        if not session.in_transaction():
            await asyncio.to_thread(shutil.rmtree, session_dir, ignore_errors=True)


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
            .join(Project, Project.id == DocumentChunk.project_id)
            .where(DocumentChunk.id == chunk_id, FileAsset.project_id == Project.id, FileAsset.index_status == "READY",
                   FileAsset.is_deleted.is_(False), Project.status.in_(SEARCHABLE_PROJECT_STATUS))
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "引用片段不存在")

    chunk, file = row
    allowed = await allowed_source_ids(session, user)
    if not source_visible(allowed, file.source_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权查看该片段")

    body = chunk_body(chunk.content)
    related = await related_files(session, file.project_id, allowed, file.id, chunk.id)
    return {
        "chunk_id": str(chunk.id),
        "file_id": str(file.id),
        "version_no": file.version_no,
        "related_files": related.get(file.id, []),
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


def _file_summary(file: FileAsset, uploader: User | None, first_chunk: uuid.UUID | None) -> dict:
    return {
        "id": str(file.id),
        "file_name": file.file_name,
        "relative_path": file.relative_path,
        "version_no": file.version_no,
        "parent_file_id": str(file.parent_file_id) if file.parent_file_id else None,
        "index_status": file.index_status,
        "file_size": file.file_size,
        "sha256": file.sha256_hash,
        "uploader": uploader.display_name if uploader else None,
        "graduated": bool(uploader and uploader.status == "graduated"),
        "mtime": file.mtime.isoformat() if file.mtime else None,
        "lines": file.content_metrics.get("lines"),
        "functions": file.content_metrics.get("functions"),
        "pages": file.content_metrics.get("pages"),
        "chunk_id": str(first_chunk) if first_chunk and file.index_status == "READY" else None,
        "created_at": file.created_at.isoformat() if file.created_at else None,
    }


async def _accessible_file(
    file_id: uuid.UUID,
    user: User,
    session: AsyncSession,
) -> FileAsset:
    file = await session.scalar(select(FileAsset).join(Project, Project.id == FileAsset.project_id).where(
        FileAsset.id == file_id, FileAsset.is_deleted.is_(False), FileAsset.index_status != "SKIPPED",
        Project.status.in_(SEARCHABLE_PROJECT_STATUS),
    ))
    if file is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "文件不存在")
    allowed = await allowed_source_ids(session, user)
    if not source_visible(allowed, file.source_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "无权查看该文件")
    return file


async def _materialize_file(session: AsyncSession, file: FileAsset):
    """把原始文件落到本地路径；S3/数据库/压缩包成员会生成响应后清理的临时文件。"""
    try:
        if file.source_id:
            source = await session.get(DataSource, file.source_id)
            if source is None:
                raise HTTPException(status.HTTP_404_NOT_FOUND, "文件所属数据源不存在")
            adapter = await get_adapter(source)
        else:
            from app.services.sources.local import LocalAdapter, UploadAdapter

            adapter = (
                UploadAdapter({"root": str(settings.upload_root_path)})
                if file.source_type == "web_upload"
                else LocalAdapter({"root": str(settings.nas_root)})
            )
        locator = file.locator or {"path": file.relative_path}
        return await adapter.materialize(locator)
    except HTTPException:
        raise
    except SourceError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"原始文件不可读取：{exc}") from exc
    except Exception as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"原始文件读取失败：{exc}") from exc


def _decode_preview(raw: bytes, truncated: bool) -> str:
    """兼容 UTF-8 / GB18030；仅当截断发生在末尾时容忍不完整字符。"""
    for enc in ("utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError as exc:
            if truncated and exc.start >= len(raw) - 4:
                return raw.decode(enc, errors="ignore")
    return raw.decode("utf-8", errors="ignore")


def _read_text_preview(path: Path) -> tuple[str, bool]:
    with path.open("rb") as handle:
        raw = handle.read(FILE_PREVIEW_BYTE_LIMIT + 1)
    truncated = len(raw) > FILE_PREVIEW_BYTE_LIMIT
    if truncated:
        raw = raw[:FILE_PREVIEW_BYTE_LIMIT]
    text = _decode_preview(raw, truncated)
    if len(text) > FILE_PREVIEW_CHAR_LIMIT:
        return text[:FILE_PREVIEW_CHAR_LIMIT], True
    return text, truncated


_LINE_RANGE_RE = re.compile(r"\(L(\d+)-L(\d+)\)")


def _chunks_to_text(chunks: list[DocumentChunk], *, align_lines: bool) -> tuple[str | None, bool]:
    """把索引分块拼回预览文本；源码分块按头部行号范围对齐到原始行号。"""
    out: list[str] = []
    total = 0
    last_line = 0
    for chunk in chunks:
        body = chunk_body(chunk.content).strip("\n")
        if not body.strip():
            continue
        match = _LINE_RANGE_RE.search(chunk.content.split("----", 1)[0]) if align_lines else None
        if match:
            start = int(match.group(1))
            newlines = max(0, start - 1) if last_line == 0 else max(1, start - last_line)
        elif last_line == 0:
            newlines = 0
        else:
            newlines = 2
        remaining = FILE_PREVIEW_CHAR_LIMIT - total
        if remaining <= 0:
            return "".join(out) or None, True
        if newlines > remaining:
            out.append("\n" * remaining)
            return "".join(out), True
        if newlines:
            out.append("\n" * newlines)
            total += newlines
        remaining = FILE_PREVIEW_CHAR_LIMIT - total
        if len(body) > remaining:
            out.append(body[:remaining])
            return "".join(out), True
        out.append(body)
        total += len(body)
        last_line = (1 if last_line == 0 else last_line) + newlines + body.count("\n")
    return "".join(out) or None, False


async def _preview_from_chunks(
    session: AsyncSession,
    file: FileAsset,
    *,
    align_lines: bool,
) -> tuple[str | None, bool]:
    chunks = (
        await session.scalars(
            select(DocumentChunk)
            .where(DocumentChunk.file_id == file.id)
            .order_by(DocumentChunk.chunk_index)
        )
    ).all()
    return _chunks_to_text(list(chunks), align_lines=align_lines)


@router.get("/files/{file_id}/preview")
async def preview_file(
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """文件查看页数据：文本/源码全文、PDF/图片类型标记与文档提取正文。"""
    file = await _accessible_file(file_id, user, session)
    project = await session.get(Project, file.project_id) if file.project_id else None
    ext = (file.file_ext or Path(file.file_name).suffix).lower()
    if ext and not ext.startswith("."):
        ext = f".{ext}"
    mime = mimetypes.guess_type(file.file_name)[0] or ""
    content: str | None = None
    truncated = False
    from_index = False
    note: str | None = None

    if file.doc_type == "code" or ext in TEXT_PREVIEW_EXTS or mime.startswith("text/"):
        kind = "text"
        try:
            materialized = await _materialize_file(session, file)
            try:
                content, truncated = await asyncio.to_thread(_read_text_preview, materialized.path)
            finally:
                if materialized.cleanup:
                    materialized.path.unlink(missing_ok=True)
        except (HTTPException, OSError):
            content, truncated = await _preview_from_chunks(session, file, align_lines=True)
            from_index = True
            note = (
                "原始文件当前不可访问，以下为索引保存的正文预览；下载原文件需先恢复数据源连接。"
                if content
                else "原始文件当前不可访问，且未找到索引正文，请检查数据源连接后再试。"
            )
    elif ext == ".pdf" or mime == "application/pdf":
        kind = "pdf"
    elif ext in IMAGE_EXTS or mime.startswith("image/"):
        kind = "image"
    elif ext in DOCUMENT_PREVIEW_EXTS:
        kind = "document"
        content, truncated = await _preview_from_chunks(session, file, align_lines=False)
        from_index = True
        note = "在线预览为索引提取的正文，排版以原文件为准。" if content else "该文档尚未提取到可展示正文，请下载原文件查看。"
    else:
        kind = "binary"
        note = "该格式暂不支持在线预览，请下载原文件查看。"

    return {
        "id": str(file.id),
        "file_name": file.file_name,
        "relative_path": file.relative_path,
        "doc_type": file.doc_type,
        "language": file.language,
        "file_size": file.file_size,
        "file_ext": ext,
        "mime": mime or "application/octet-stream",
        "version_no": file.version_no,
        "index_status": file.index_status,
        "project_id": str(file.project_id) if file.project_id else None,
        "project_name": project.name if project else None,
        "kind": kind,
        "content": content,
        "truncated": truncated,
        "from_index": from_index,
        "note": note,
    }


@router.get("/files/{file_id}/download")
async def download_file(
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """下载原始文件；临时落地文件在响应完成后自动清理。"""
    file = await _accessible_file(file_id, user, session)
    materialized = await _materialize_file(session, file)
    if not materialized.path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "原始文件不存在")
    background = (
        BackgroundTask(lambda: materialized.path.unlink(missing_ok=True))
        if materialized.cleanup
        else None
    )
    media_type = mimetypes.guess_type(file.file_name)[0] or "application/octet-stream"
    return FileResponse(
        path=materialized.path,
        media_type=media_type,
        filename=file.file_name,
        background=background,
    )


@router.get("/files/{file_id}/versions")
async def list_file_versions(
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """查看同一项目、同一来源路径的版本链。历史版本只读，不返回文件内容。"""
    file = await _accessible_file(file_id, user, session)
    rows = await session.execute(
        select(FileAsset, User, DocumentChunk.id)
        .outerjoin(User, User.id == FileAsset.uploaded_by)
        .outerjoin(DocumentChunk, (DocumentChunk.file_id == FileAsset.id) & (DocumentChunk.chunk_index == 0))
        .where(FileAsset.project_id == file.project_id, FileAsset.source_id == file.source_id,
               version_group() == (file.version_group or file.id), FileAsset.is_deleted.is_(False),
               FileAsset.index_status != "SKIPPED")
        .order_by(FileAsset.version_no.desc())
    )
    versions = [_file_summary(*row) for row in rows]
    return {
        "file_id": str(file.id),
        "active_id": next((v["id"] for v in versions if v["index_status"] == "READY"), None),
        "versions": versions,
    }


@router.get("/files/{file_id}/links")
async def list_file_links(
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """查看报告与源码的双向互指关系。"""
    file = await _accessible_file(file_id, user, session)
    related = await related_files(session, file.project_id, await allowed_source_ids(session, user), file.id)
    return {"file_id": str(file.id), "links": related.get(file.id, [])}
