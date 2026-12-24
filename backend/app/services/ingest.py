"""索引任务：流式解析、页级检查点、批量向量化与可恢复 worker。

针对几十万页的大文档，核心约束：
  * 不把整份文件读进内存：解析器逐页/逐单元产出，文件通过数据源适配器落地临时路径；
  * 页级检查点：每处理 N 个单元提交一次游标，进程崩溃或重启后从断点继续；
  * 单页失败不拖垮整份文档：解析单元自带状态（EMPTY / OCR_NEEDED / FAILED）；
  * 向量化按批提交，与分块、游标在同一事务里落库，避免半成品；
  * 向量按模型隔离，换 embedding 模型只重嵌入、不重切文本。
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import socket
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import and_, delete, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ai_client import BillingUnavailable
from app.core.config import settings
from app.core.db import AsyncSessionLocal
from app.models.entities import (
    ChunkEmbedding,
    DataSource,
    DocumentChunk,
    DocumentPage,
    EmbeddingProfile,
    FileAsset,
    IndexJob,
    Project,
)
from app.services.classify import IMAGE_EXTS, redact_knowledge
from app.services.file_links import REPORT_TYPES, refresh_project_links
from app.services.file_versions import latest_version
from app.services.embedding_profiles import (
    embed_texts,
    enqueue_reembed_active,
    get_active_profile,
    get_profile_by_key,
    mark_profile_failed_async,
    maybe_activate_profile,
    publish_file_embeddings,
    resolve_active_profile,
)
from app.services.parsers import (
    DocumentParseError,
    DocumentUnit,
    count_units,
    iter_units,
)
from app.services.sources.registry import get_adapter
from app.services.vector_store import vector_store

logger = logging.getLogger("myrag.ingest")

# 纯文本切分的单块目标字符数（与 nas.md 8.2 一致）
CHUNK_TARGET = 700
CHUNK_OVERLAP = 60

# 工作进程标识，写入 index_jobs.worker_id，便于排查任务被谁抢走
_WORKER_ID = f"{socket.gethostname()}-{os.getpid()}-{uuid.uuid4().hex[:6]}"
_billing_paused_until = 0.0


@dataclass(slots=True)
class ChunkDraft:
    """切片草稿：切分阶段产出，向量化阶段只关心 text 与位置信息。"""

    text: str
    symbol: str | None = None
    start_line: int | None = None
    end_line: int | None = None
    page_start: int | None = None
    page_end: int | None = None
    section_path: str | None = None
    chunk_level: str = "page"


# ---------------------------------------------------------------------------
# 任务入队
# ---------------------------------------------------------------------------

async def enqueue_approved(session: AsyncSession, files: list[FileAsset]) -> None:
    """审核锁内批量入队，已有活动任务由数据库的部分唯一索引保护。"""
    for start in range(0, len(files), 1000):
        rows = [{"file_id": f.id, "project_id": f.project_id, "kind": "ingest",
                 "status": "pending", "max_attempts": settings.index_job_max_attempts}
                for f in files[start:start + 1000]]
        await session.execute(pg_insert(IndexJob).values(rows).on_conflict_do_nothing())


async def enqueue_ingest(session: AsyncSession, file: FileAsset) -> IndexJob:
    """为一个文件创建入库任务；已有待处理/运行中任务时直接返回它。"""
    existing = (
        await session.execute(
            select(IndexJob).where(
                IndexJob.file_id == file.id,
                IndexJob.kind == "ingest",
                IndexJob.status.in_(("pending", "running")),
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing
    job = IndexJob(
        file_id=file.id,
        project_id=file.project_id,
        kind="ingest",
        status="pending",
        max_attempts=settings.index_job_max_attempts,
    )
    session.add(job)
    await session.flush()
    return job


async def enqueue_project_ingest(session: AsyncSession, project_id: str | uuid.UUID) -> int:
    """只重试最新版本。混合文档只补缺页，保留已发布的原文和引用 id。"""
    try:
        pid = project_id if isinstance(project_id, uuid.UUID) else uuid.UUID(str(project_id))
    except ValueError:
        return 0
    eligible = FileAsset.index_status.in_(("PENDING", "FAILED"))
    if settings.ocr_enabled:
        eligible |= (FileAsset.index_status == "READY") & (FileAsset.ocr_needed > 0)
    files = (
        await session.execute(
            select(FileAsset).where(
                FileAsset.project_id == pid,
                latest_version(), eligible,
                ~select(IndexJob.id).where(IndexJob.file_id == FileAsset.id, IndexJob.kind == "ingest",
                                           IndexJob.status.in_(("pending", "running"))).exists(),
            ).with_for_update()
        )
    ).scalars().all()
    for file in files:
        if file.index_status == "READY":
            job = await enqueue_ingest(session, file)
            job.cursor = {"ocr_only": True, "sha256": file.sha256_hash}
            continue
        file.index_status = "PENDING"
        file.error_msg = None
        await enqueue_ingest(session, file)
    return len(files)


async def enqueue_reembed_all(session: AsyncSession) -> int:
    """为所有缺少当前生效模型向量的文件排队重嵌入，返回涉及文件数。"""
    files, _ = await enqueue_reembed_active(session)
    return files


# ---------------------------------------------------------------------------
# 分块与上下文头
# ---------------------------------------------------------------------------

def _sha256_text(text_value: str) -> str:
    return hashlib.sha256(text_value.encode("utf-8")).hexdigest()


def _split_unit_drafts(unit: DocumentUnit) -> Iterator[ChunkDraft]:
    """逐块交给向量批次，避免大页所有草稿和向量同时驻留内存。"""
    if unit.chunk_level == "function" and len(unit.text) <= 3000:
        yield ChunkDraft(text=unit.text, symbol=unit.section, start_line=unit.line_start,
                         end_line=unit.line_end, page_start=unit.page_no, page_end=unit.page_no,
                         section_path=unit.section, chunk_level="function")
        return

    lines = unit.text.splitlines()
    if not lines:
        return

    buffer: list[str] = []
    buffer_len = 0
    start_idx = 0

    def flush(end_idx: int) -> Iterator[ChunkDraft]:
        nonlocal buffer, buffer_len
        first, last = 0, len(buffer)
        while first < last and not buffer[first].strip():
            first += 1
        while last > first and not buffer[last - 1].strip():
            last -= 1
        if first < last:
            body = "\n".join(buffer[first:last])
            start_line = (unit.line_start + start_idx + first) if unit.line_start else None
            end_line = (unit.line_start + end_idx - (len(buffer) - last)) if unit.line_start else None
            yield ChunkDraft(text=body, symbol=unit.section, start_line=start_line, end_line=end_line,
                             page_start=unit.page_no, page_end=unit.page_no, section_path=unit.section,
                             chunk_level=unit.chunk_level)
        buffer = []
        buffer_len = 0

    for idx, line in enumerate(lines):
        # 单行超长（例如 PDF 无换行的大段文字）：直接按字符硬切
        if len(line) > CHUNK_TARGET * 2:
            yield from flush(idx - 1)
            for pos in range(0, len(line), CHUNK_TARGET):
                body = line[pos : pos + CHUNK_TARGET].strip()
                if body:
                    start_line = (unit.line_start + idx) if unit.line_start else None
                    yield ChunkDraft(text=body, symbol=unit.section, start_line=start_line, end_line=start_line,
                                     page_start=unit.page_no, page_end=unit.page_no, section_path=unit.section,
                                     chunk_level=unit.chunk_level)
            start_idx = idx + 1
            continue

        if buffer_len and buffer_len + len(line) + 1 > CHUNK_TARGET:
            yield from flush(idx - 1)
            start_idx = idx
        buffer.append(line)
        buffer_len += len(line) + 1

    yield from flush(len(lines) - 1)


def _build_header(project: Project, file: FileAsset, draft: ChunkDraft) -> str:
    """构造分块上下文头。检索命中后，用户第一眼看到的就是这几行。"""
    if file.doc_type == "code":
        loc = (
            f"L{draft.start_line}-L{draft.end_line}"
            if draft.start_line and draft.end_line
            else "全文"
        )
        symbol = draft.symbol or "文件片段"
        return (
            f"[项目] {project.name}\n"
            f"[文件] {file.relative_path} ({loc})\n"
            f"[符号] {symbol}\n"
            + "-" * 40
        )

    page = ""
    if draft.page_start:
        if draft.page_end and draft.page_end != draft.page_start:
            page = f" (第{draft.page_start}-{draft.page_end}页)"
        else:
            page = f" (第{draft.page_start}页)"
    section = draft.section_path or draft.symbol
    section_line = f"[章节] {section}" if section else "[章节] 正文"
    return (
        f"[项目] {project.name}\n"
        f"[文档] {file.file_name}{page}\n"
        f"{section_line}\n"
        + "-" * 40
    )


# ---------------------------------------------------------------------------
# 数据源定位与文件落地
# ---------------------------------------------------------------------------

async def _adapter_for_file(session: AsyncSession, file: FileAsset):
    """取文件所属数据源的适配器；兼容没有 source_id 的旧记录。"""
    if file.source_id:
        source = await session.get(DataSource, file.source_id)
        if source is None:
            raise RuntimeError("文件所属数据源不存在")
        return await get_adapter(source)
    # 兼容旧数据：按 source_type 构造临时本地适配器
    from app.services.sources.local import LocalAdapter, UploadAdapter

    if file.source_type == "web_upload":
        return UploadAdapter({"root": str(settings.upload_root_path)})
    return LocalAdapter({"root": str(settings.nas_root)})


def _locator_for_file(file: FileAsset) -> dict[str, Any]:
    """取文件定位；旧记录用 relative_path 回退。"""
    locator = file.locator or {}
    if locator:
        return locator
    return {"path": file.relative_path}


class SourceChangedError(DocumentParseError):
    """当前内容与已审核版本不同，不能在原文件记录下继续索引。"""


def _source_stamp(path: Path) -> list[int]:
    """本地大文件轮转时用轻量属性识别替换与原地改写，避免每片全量读取。"""
    stat = path.stat()
    return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns]


def _verify_source(path: Path, approved_hash: str, previous: list[int] | None) -> list[int]:
    """首次解析、文件属性变化和重新下载时，流式比对审核时的内容指纹。"""
    stamp = _source_stamp(path)
    if stamp != previous:
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != approved_hash or _source_stamp(path) != stamp:
            raise SourceChangedError("源文件与已审核版本不符，请重新扫描并审核变更")
    return stamp


# ---------------------------------------------------------------------------
# 入库任务执行
# ---------------------------------------------------------------------------

async def _delete_file_chunks(session: AsyncSession, file_id: uuid.UUID, min_index: int | None = None) -> None:
    """删除文件的分块（级联删除向量与页记录）。"""
    stmt = delete(DocumentChunk).where(DocumentChunk.file_id == file_id)
    if min_index is not None:
        stmt = stmt.where(DocumentChunk.chunk_index >= min_index)
    await session.execute(stmt)


async def _flush_chunks(
    session: AsyncSession,
    file: FileAsset,
    project: Project,
    pending: list[tuple[ChunkDraft, str, str]],
    next_chunk_index: int,
    profile: EmbeddingProfile,
) -> int:
    """把一批分块送去向量化并写入数据库，返回新的 chunk_index。"""
    if not pending:
        return next_chunk_index
    payloads = [item[1] for item in pending]
    vectors = await embed_texts(session, payloads, profile=profile, indexing=True)

    chunks: list[DocumentChunk] = []
    for offset, (draft, payload, content_hash) in enumerate(pending):
        chunk = DocumentChunk(
            id=uuid.uuid4(),
            project_id=project.id,
            file_id=file.id,
            chunk_index=next_chunk_index + offset,
            doc_type=file.doc_type,
            language=file.language,
            symbol_name=draft.symbol,
            start_line=draft.start_line,
            end_line=draft.end_line,
            page_num=draft.page_start,
            page_start=draft.page_start,
            page_end=draft.page_end,
            section_path=draft.section_path,
            chunk_level=draft.chunk_level,
            content_hash=content_hash,
            char_count=len(payload),
            content=payload,
            embedding=[],
        )
        chunks.append(chunk)
    session.add_all(chunks)
    await session.flush()

    await vector_store.upsert(
        session,
        [{"chunk_id": chunk.id, "vector": vector} for chunk, vector in zip(chunks, vectors, strict=True)],
        model=profile.model_key,
        dim=int(profile.dim),
    )
    return next_chunk_index + len(chunks)


async def _checkpoint(
    session: AsyncSession,
    job: IndexJob,
    file: FileAsset,
    cursor: dict[str, Any],
    progress: dict[str, Any],
    *,
    yield_to_queue: bool,
) -> None:
    """原子保存检查点。到达轮转上限时同一次提交就把任务放回队尾。"""
    now = datetime.now(UTC)
    job.cursor = cursor
    job.updated_at = now
    file.pages_done = int(progress.get("units_done") or 0)
    file.ocr_needed = int(progress.get("ocr_units") or 0)
    file.chunks_count = int(cursor.get("chunk_index") or 0)
    # 下一批会继续修改 progress。JSONB 不跟踪原地修改，必须为本次提交保存独立快照。
    job.progress = {**progress, "chunks_done": file.chunks_count}
    if yield_to_queue:
        job.status = "pending"
        job.worker_id = None
        job.heartbeat_at = None
        # 归还领取时增加的次数，正常轮转不消耗重试额度。
        job.attempts = max(0, job.attempts - 1)
        file.index_status = "PENDING"
    else:
        job.heartbeat_at = now
    await session.commit()


async def _append_unit(session, file, project, profile, pending, next_index, unit) -> int:
    """批次上限按分块而非整页计算，单个超长页面也不能突破模型请求上限。"""
    unit.text = unit.text.replace("\x00", "")
    if unit.section:
        unit.section = unit.section.replace("\x00", "")[:255]
    redact = (file.content_metrics or {}).get("redact_knowledge")
    if redact:
        unit.text = redact_knowledge(unit.text)
        if unit.section:
            unit.section = redact_knowledge(unit.section)
    for draft in _split_unit_drafts(unit):
        header = _build_header(project, file, draft)
        payload = f"{redact_knowledge(header) if redact else header}\n{draft.text}"
        pending.append((draft, payload, _sha256_text(payload)))
        if len(pending) >= max(1, settings.index_embed_batch):
            next_index = await _flush_chunks(session, file, project, pending, next_index, profile)
            pending.clear()
    return next_index


async def _refresh_links(session: AsyncSession, file: FileAsset) -> None:
    # 关联是派生数据，不占用模型发布的全局事务锁，也不能导致已发布的文件变成 FAILED。
    if file.doc_type not in (*REPORT_TYPES, "code"):
        return
    try:
        if (file.content_metrics or {}).get("redact_knowledge"):
            # 大批导入期间每完成一个文件都遍历全项目，会反复读取同一批报告。
            busy = await session.scalar(select(IndexJob.id).where(
                IndexJob.project_id == file.project_id, IndexJob.kind == "ingest",
                IndexJob.status.in_(("pending", "running")),
            ).limit(1))
            if busy:
                return
            await refresh_project_links(session, file.project_id)
        else:
            await refresh_project_links(session, file.project_id, file)
        await session.commit()
    except Exception:
        await session.rollback()
        logger.exception("生成文件互指失败，可用 file_links 模块重新生成")


async def _retry_ocr(session, job, file, project, profile) -> None:
    """逐批修复缺页。新分块、页状态、发布和下一页游标一次提交，失败不动旧索引。"""
    cursor = dict(job.cursor)
    if file.index_status != "READY" or file.sha256_hash != cursor["sha256"] or not settings.ocr_enabled:
        raise DocumentParseError("补识别需要启用 OCR 且原版本仍处于就绪状态")
    limit = max(1, min(settings.index_units_per_claim or 64, settings.index_page_batch))
    pages = (await session.scalars(select(DocumentPage).where(
        DocumentPage.file_id == file.id, DocumentPage.status == "OCR_NEEDED",
        DocumentPage.unit_no > cursor.get("last_page", 0),
    ).order_by(DocumentPage.unit_no).limit(limit + 1))).all()
    adapter = await _adapter_for_file(session, file)
    local = await adapter.materialize(_locator_for_file(file))
    try:
        stamp = await asyncio.to_thread(_verify_source, local.path, file.sha256_hash,
                                        None if local.cleanup else cursor.get("source_stamp"))
        pending = []
        next_index = file.chunks_count
        metrics = dict(file.content_metrics)
        for page in pages[:limit]:
            iterator = iter_units(file.file_name, local.path, start_index=page.unit_no, max_units=page.unit_no)
            try:
                unit = await asyncio.to_thread(next, iterator, None)
            finally:
                iterator.close()
            cursor["last_page"] = page.unit_no
            if unit and unit.index == page.unit_no and unit.status == "EMPTY":
                # 补页时核实为纯白的扫描页保留原页码，不计入 OCR 文字，也不生成分块。
                page.status, page.error_msg = "EMPTY", None
                page.char_count, page.content_hash = 0, None
                file.ocr_needed = max(0, file.ocr_needed - 1)
                continue
            if not unit or unit.index != page.unit_no or unit.status != "OK" or not unit.text.strip():
                page.error_msg = (unit.error if unit else None) or "OCR 未提取到文字"
                cursor["error"] = page.error_msg
                continue
            next_index = await _append_unit(session, file, project, profile, pending, next_index, unit)
            page.status, page.error_msg = "OK", None
            page.char_count, page.content_hash = len(unit.text), _sha256_text(unit.text)
            file.ocr_needed = max(0, file.ocr_needed - 1)
            metrics["ocr_success_units"] = int(metrics.get("ocr_success_units", 0)) + int(unit.ocr_used)
        next_index = await _flush_chunks(session, file, project, pending, next_index, profile)
        if await asyncio.to_thread(_source_stamp, local.path) != stamp:
            raise SourceChangedError("补识别期间文件有变化，请重新扫描并审核")
        if len(pages) <= limit and not local.cleanup and cursor.get("source_stamp"):
            await asyncio.to_thread(_verify_source, local.path, file.sha256_hash, None)
        cursor["source_stamp"] = stamp
        job.cursor = cursor
        file.chunks_count = next_index
        file.content_metrics = {**metrics, "ocr_pending_units": file.ocr_needed}
        if metrics.get("ocr_success_units"):
            file.parse_engine = f"{_engine_name(file)}+tesseract"
        job.progress = {"ocr_units": file.ocr_needed, "ocr_success_units": metrics.get("ocr_success_units", 0)}
        warnings = []
        if metrics.get("failed_units"):
            warnings.append(f"{metrics['failed_units']} 个解析单元失败")
        if file.ocr_needed:
            warnings.append(f"{file.ocr_needed} 页待识别。{cursor.get('error', '')}")
        file.error_msg = "；".join(warnings)[:500] or None
        file.updated_at = job.updated_at = datetime.now(UTC)
        if len(pages) > limit:
            job.status, job.worker_id, job.heartbeat_at = "pending", None, None
            job.attempts = max(0, job.attempts - 1)
        else:
            job.status = "failed" if file.ocr_needed else "done"
            job.error = file.error_msg if file.ocr_needed else None
            job.finished_at = job.updated_at
        await publish_file_embeddings(session, file.id)
        await session.commit()
        if job.status != "pending":
            await _refresh_links(session, file)
    finally:
        if local.cleanup:
            local.path.unlink(missing_ok=True)


async def _run_ingest_job(session: AsyncSession, job: IndexJob) -> None:
    """执行一个入库任务，支持断点续跑。"""
    # 入库统一使用当前生效的向量模型档案
    embed_profile = await get_active_profile(session)
    if embed_profile is None:
        embed_profile = await resolve_active_profile(session)
    file = await session.get(FileAsset, job.file_id)
    if file is None or file.is_deleted:
        job.status = "canceled"
        job.finished_at = datetime.now(UTC)
        await session.commit()
        return
    project = await session.get(Project, file.project_id or job.project_id)
    if project is None:
        raise RuntimeError("文件所属集合不存在")

    cursor = dict(job.cursor or {})
    if cursor.get("ocr_only"):
        await _retry_ocr(session, job, file, project, embed_profile)
        return
    # 旧版游标没有记录内容版本，不能确信已写入分块来自同一份资料。
    if cursor.get("sha256") != file.sha256_hash:
        cursor = {}
        job.cursor = {}
    progress = dict(job.progress or {})
    unit_cursor = int(cursor.get("unit_index") or 1)
    chunk_cursor = int(cursor.get("chunk_index") or 0)
    resuming = bool(cursor)

    # 1) 初始化或回滚未提交的半成品
    if not resuming:
        await _delete_file_chunks(session, file.id)
        await session.execute(delete(DocumentPage).where(DocumentPage.file_id == file.id))
        file.pages_total = 0
        file.pages_done = 0
        file.chunks_count = 0
        file.ocr_needed = 0
        progress = {
            "units_done": 0,
            "units_total": 0,
            "failed_units": 0,
            "ocr_units": 0,
            "ocr_success_units": 0,
        }
    else:
        # 从检查点重做：删除游标之后的分块与页记录，保证幂等
        await _delete_file_chunks(session, file.id, min_index=chunk_cursor)
        await session.execute(
            delete(DocumentPage).where(
                DocumentPage.file_id == file.id, DocumentPage.unit_no >= unit_cursor
            )
        )
        file.pages_done = max(0, unit_cursor - 1)
        file.chunks_count = chunk_cursor
        progress["units_done"] = max(0, unit_cursor - 1)

    file.index_status = "PARSING"
    file.error_msg = None
    job.progress = {**progress, "chunks_done": chunk_cursor}
    job.worker_id = _WORKER_ID
    job.heartbeat_at = datetime.now(UTC)
    await session.commit()

    # 2) 把文件落地到本地临时路径（S3/数据库会下载或导出，本地直接返回路径）
    adapter = await _adapter_for_file(session, file)
    materialized = None
    try:
        materialized = await adapter.materialize(_locator_for_file(file))
        path: Path = materialized.path
        previous = None if materialized.cleanup else cursor.get("source_stamp")
        stamp = await asyncio.to_thread(_verify_source, path, file.sha256_hash, previous)

        text_cursor = cursor.get("text_cursor")

        async def next_cursor(unit_index: int, chunk_index: int) -> dict[str, Any]:
            """每次提交前确认解析期间没有改写，防止中途替换的内容成为有效检查点。"""
            if await asyncio.to_thread(_source_stamp, path) != stamp:
                raise SourceChangedError("解析期间源文件已更改，请重新扫描并审核变更")
            return {"unit_index": unit_index, "chunk_index": chunk_index,
                    "sha256": file.sha256_hash, "source_stamp": stamp, "text_cursor": text_cursor}

        # 断点续跑时复用已记录的总数，避免大文档每次让出后都重新统计
        total_units = int(progress.get("units_total") or 0)
        if not total_units:
            total_units = await asyncio.to_thread(count_units, file.file_name, path)
        if total_units:
            file.pages_total = total_units
            progress["units_total"] = total_units
            job.progress = {**job.progress, "units_total": total_units}
            await session.commit()

        iterator = iter_units(
            file.file_name,
            path,
            language=file.language,
            doc_type=file.doc_type,
            start_index=unit_cursor,
            text_cursor=text_cursor,
            max_units=settings.index_max_units_per_file or 0,
        )

        pending: list[tuple[ChunkDraft, str, str]] = []
        next_chunk_index = chunk_cursor
        processed_units = max(0, unit_cursor - 1)
        failed_units = int(progress.get("failed_units") or 0)
        ocr_units = int(progress.get("ocr_units") or 0)
        ocr_success_units = int(progress.get("ocr_success_units") or 0)
        symbols = int(progress.get("symbols") or 0)
        physical_pages = int(progress.get("pages") or 0)
        last_unit_index = processed_units
        batch_counter = 0
        # 单次抢占处理的单元计数，达到上限后主动让出，避免大文档饿死其他文件
        slice_units = 0
        units_per_claim = max(0, int(settings.index_units_per_claim))

        try:
            while True:
                unit = await asyncio.to_thread(next, iterator, None)
                if unit is None:
                    break

                last_unit_index = unit.index
                if unit.chunk_level == "html_source":
                    file.doc_type, file.language = "code", "html"
                    unit.chunk_level = "section"
                text_cursor = unit.text_cursor
                if unit.page_no:
                    physical_pages = unit.page_no
                if unit.chunk_level == "function" and unit.section and (" (" not in unit.section or " (1/" in unit.section):
                    symbols += 1
                processed_units = unit.index
                slice_units += 1
                page_status = unit.status if unit.status != "OK" else "OK"
                page_row = DocumentPage(
                    file_id=file.id,
                    unit_no=unit.index,
                    page_no=unit.page_no,
                    char_count=len(unit.text or ""),
                    content_hash=_sha256_text(unit.text or "") if unit.text else None,
                    status=page_status,
                    error_msg=unit.error,
                )
                session.add(page_row)

                if unit.status != "OK" or not (unit.text or "").strip():
                    if unit.status == "OCR_NEEDED":
                        ocr_units += 1
                        progress.setdefault("ocr_error", f"第 {unit.page_no} 页：{unit.error or 'OCR 未启用'}")
                    elif unit.status == "FAILED":
                        failed_units += 1
                        progress.setdefault("parse_error", unit.error or "页面解析失败")
                else:
                    if unit.ocr_used:
                        ocr_success_units += 1
                    next_chunk_index = await _append_unit(
                        session, file, project, embed_profile, pending, next_chunk_index, unit
                    )

                batch_counter += 1
                yield_to_queue = units_per_claim > 0 and slice_units >= units_per_claim
                if yield_to_queue or batch_counter >= max(1, settings.index_page_batch):
                    next_chunk_index = await _flush_chunks(
                        session, file, project, pending, next_chunk_index, embed_profile
                    )
                    pending = []
                    progress.update(
                        {
                            "units_done": processed_units,
                            "failed_units": failed_units,
                            "ocr_units": ocr_units,
                            "ocr_success_units": ocr_success_units,
                            "symbols": symbols, "pages": physical_pages,
                        }
                    )
                    await _checkpoint(
                        session,
                        job,
                        file,
                        await next_cursor(unit.index + 1, next_chunk_index),
                        progress,
                        yield_to_queue=yield_to_queue,
                    )
                    if yield_to_queue:
                        return
                    batch_counter = 0
        finally:
            try:
                iterator.close()
            except Exception:
                pass

        # 3) 收尾：刷出剩余分块，更新最终状态
        next_chunk_index = await _flush_chunks(
            session, file, project, pending, next_chunk_index, embed_profile
        )
        # 本地/NAS 复制工具可能保留原时间戳。多片任务最终发布前再核对一次全文，
        # 保持每个大文件常数次全量校验，避免每次轮转都重读整份报告。
        if resuming and not materialized.cleanup:
            await asyncio.to_thread(_verify_source, path, file.sha256_hash, None)
        file.pages_total = file.pages_total or last_unit_index
        file.pages_done = last_unit_index
        file.chunks_count = next_chunk_index
        file.ocr_needed = ocr_units
        file.parse_engine = (text_cursor or {}).get("engine") or _engine_name(file)
        file.content_metrics = {
            **(file.content_metrics or {}),
            **({"pages": physical_pages} if physical_pages else {}),
            **({"functions": symbols} if file.doc_type == "code" and not text_cursor else {}),
            "failed_units": failed_units,
            "ocr_success_units": ocr_success_units,
            "ocr_pending_units": ocr_units,
        }
        if ocr_success_units and file.parse_engine:
            file.parse_engine = f"{file.parse_engine}+tesseract"

        if next_chunk_index == 0:
            file.index_status = "FAILED"
            file.error_msg = progress.get("ocr_error") or progress.get("parse_error") or "没有可索引的文字（可能是空文档）"
            job.status = "failed"
            job.error = file.error_msg
        else:
            file.index_status = "READY"
            warnings = []
            if failed_units:
                warnings.append(f"{failed_units} 个解析单元失败")
            if ocr_units:
                warnings.append(f"{ocr_units} 页待识别。{progress.get('ocr_error', '')}")
            file.error_msg = "；".join(warnings)[:500] if warnings else None
            job.status = "done"

        job.finished_at = datetime.now(UTC)
        progress.update(
            {
                "units_done": last_unit_index,
                "units_total": file.pages_total,
                "failed_units": failed_units,
                "ocr_units": ocr_units,
                "ocr_success_units": ocr_success_units,
                "chunks_done": next_chunk_index,
            }
        )
        job.progress = progress
        job.cursor = await next_cursor(last_unit_index + 1, next_chunk_index)
        job.updated_at = datetime.now(UTC)
        file.updated_at = job.finished_at

        if next_chunk_index:
            await publish_file_embeddings(session, file.id)
        await session.commit()
        if next_chunk_index:
            await _refresh_links(session, file)
    finally:
        if materialized is not None and materialized.cleanup:
            try:
                materialized.path.unlink(missing_ok=True)
            except OSError:
                pass


def _engine_name(file: FileAsset) -> str:
    """记录解析引擎，方便排查大文档性能问题。"""
    ext = (file.file_ext or "").lower()
    if ext in IMAGE_EXTS:
        return "image"
    if ext == ".pdf":
        try:
            import pymupdf  # noqa: F401

            return "pymupdf"
        except ImportError:
            return "pypdf"
    if ext == ".docx":
        return "docx-stream"
    if ext == ".pptx":
        return "pptx-stream"
    if ext in {".html", ".htm"}:
        return "html-source" if file.doc_type == "code" else "html-text"
    if file.doc_type == "code":
        return "tree-sitter"
    return "text-stream"


async def _run_embed_job(session: AsyncSession, job: IndexJob) -> None:
    """重嵌入任务：只为缺少当前模型向量的分块补向量，不重切文本。"""
    file = await session.get(FileAsset, job.file_id)
    if file is None or file.is_deleted:
        job.status = "canceled"
        job.finished_at = datetime.now(UTC)
        if job.target_model:
            target = await get_profile_by_key(session, job.target_model)
            if target is not None:
                await maybe_activate_profile(session, target)
        await session.commit()
        return

    # 目标模型优先取任务指定的档案；未指定时使用当前生效档案
    profile: EmbeddingProfile | None = None
    if job.target_model:
        profile = await get_profile_by_key(session, job.target_model)
        if profile is None:
            raise DocumentParseError("重嵌入任务的目标模型档案已不存在")
    if profile is None:
        profile = await get_active_profile(session)
    if profile is None:
        profile = await resolve_active_profile(session)
    model = profile.model_key
    dim = int(profile.dim)
    cursor = dict(job.cursor or {})
    last_index = int(cursor.get("last_chunk_index", -1))
    total_done = int((job.progress or {}).get("embeddings_done") or 0)
    batch_size = max(1, settings.index_embed_batch)
    # 单次抢占最多处理的分块数，达到后主动让出，保证多文件轮转公平
    chunks_per_claim = max(0, int(settings.index_embed_chunks_per_claim))
    processed_in_claim = 0

    while True:
        stmt = (
            select(DocumentChunk)
            .outerjoin(
                ChunkEmbedding,
                and_(
                    ChunkEmbedding.chunk_id == DocumentChunk.id,
                    ChunkEmbedding.model == model,
                ),
            )
            .where(
                DocumentChunk.file_id == file.id,
                ChunkEmbedding.chunk_id.is_(None),
                DocumentChunk.chunk_index > last_index,
            )
            .order_by(DocumentChunk.chunk_index)
            .limit(batch_size)
        )
        chunks = (await session.execute(stmt)).scalars().all()
        if not chunks:
            break
        vectors = await embed_texts(
            session, [chunk.content for chunk in chunks], profile=profile, indexing=True
        )
        await vector_store.upsert(
            session,
            [
                {"chunk_id": chunk.id, "vector": vector}
                for chunk, vector in zip(chunks, vectors, strict=True)
            ],
            model=model,
            dim=dim,
        )
        last_index = chunks[-1].chunk_index
        total_done += len(chunks)
        processed_in_claim += len(chunks)
        job.cursor = {"last_chunk_index": last_index}
        job.progress = {"embeddings_done": total_done}
        job.heartbeat_at = datetime.now(UTC)
        job.updated_at = datetime.now(UTC)
        await session.commit()

        if chunks_per_claim and processed_in_claim >= chunks_per_claim:
            # 还有待嵌入分块时主动让出；没有剩余则直接走收尾
            has_more = (
                await session.execute(stmt.limit(1))
            ).scalars().first()
            if has_more is not None:
                job.status = "pending"
                job.worker_id = None
                job.heartbeat_at = None
                job.attempts = max(0, job.attempts - 1)
                job.updated_at = datetime.now(UTC)
                await session.commit()
                return

    job.status = "done"
    job.finished_at = datetime.now(UTC)
    job.updated_at = datetime.now(UTC)
    # 完成标记与激活同事务，进程退出也不会留下已完成但无人触发的切换。
    await maybe_activate_profile(session, profile)
    await session.commit()


# ---------------------------------------------------------------------------
# 任务失败处理与 worker 循环
# ---------------------------------------------------------------------------

async def _fail_job(session: AsyncSession, job: IndexJob, error: str, *, retry: bool) -> None:
    """任务失败：未超过重试次数则回到 pending 并保留游标，否则标记 failed。"""
    job.error = error[:1000]
    job.updated_at = datetime.now(UTC)
    can_retry = retry and job.attempts < job.max_attempts
    if can_retry:
        job.status = "pending"
        job.worker_id = None
        job.heartbeat_at = None
    else:
        job.status = "failed"
        job.finished_at = datetime.now(UTC)
        # 目标模型档案构建失败时标记 failed，便于管理页看到原因并重试
        if job.kind == "embed" and job.target_model:
            await mark_profile_failed_async(session, job.target_model, error)
    # 重嵌入仅改变目标模型的覆盖率，原模型的检索与文件解析状态独立。
    if job.kind == "ingest" and not (job.cursor or {}).get("ocr_only"):
        file = await session.get(FileAsset, job.file_id)
        if file is not None:
            file.index_status = "PENDING" if can_retry else "FAILED"
            file.error_msg = error[:500]
            file.updated_at = job.updated_at
    await session.commit()


async def claim_job(session: AsyncSession, *, job_id: uuid.UUID | None = None) -> uuid.UUID | None:
    """抢占一个待处理任务；同时回收心跳超时的僵尸任务。"""
    if time.monotonic() < _billing_paused_until:
        return None
    # 心跳超时阈值放宽到 4 个心跳周期且不少于 120 秒，避免长批次向量化时被误判为僵尸任务
    cutoff = datetime.now(UTC) - timedelta(
        seconds=max(settings.index_heartbeat_seconds * 4, 120)
    )
    row = (
        await session.execute(
            text(
                """
                UPDATE index_jobs
                SET status = 'running',
                    worker_id = :worker,
                    heartbeat_at = NOW(),
                    started_at = COALESCE(started_at, NOW()),
                    attempts = attempts + 1,
                    updated_at = NOW(),
                    error = NULL
                WHERE id = (
                    SELECT id FROM index_jobs
                    WHERE (CAST(:job_id AS uuid) IS NULL OR id = :job_id)
                      AND (status = 'pending'
                       OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < :cutoff)))
                    -- 按 updated_at 轮转：刚让出的任务排到队尾，保证多文件公平推进
                    ORDER BY COALESCE(updated_at, created_at) ASC, created_at ASC
                    FOR UPDATE SKIP LOCKED
                    LIMIT 1
                )
                RETURNING id
                """
            ),
            {"worker": _WORKER_ID, "cutoff": cutoff, "job_id": job_id},
        )
    ).first()
    await session.commit()
    return row.id if row else None


async def _heartbeat(job_id: uuid.UUID) -> None:
    """下载、流式校验或模型重试可能超过回收期限。独立事务只更新心跳，不提交解析中的分块。"""
    while True:
        await asyncio.sleep(max(1, settings.index_heartbeat_seconds))
        try:
            async with AsyncSessionLocal() as session:
                result = await session.execute(
                    update(IndexJob)
                    .where(IndexJob.id == job_id, IndexJob.status == "running", IndexJob.worker_id == _WORKER_ID)
                    .values(heartbeat_at=datetime.now(UTC))
                )
                await session.commit()
                if not result.rowcount:
                    return
        except Exception:
            logger.warning("索引任务 %s 暂时无法更新心跳", job_id, exc_info=True)


async def run_job(job_id: uuid.UUID) -> None:
    """执行单个任务并处理异常与重试。"""
    global _billing_paused_until
    async with AsyncSessionLocal() as session:
        # 确保数据库里已有生效模型档案（全新库/迁移后首次运行会在此初始化）
        try:
            await resolve_active_profile(session)
        except Exception:
            logger.exception("初始化向量模型档案失败，任务将按环境变量兜底执行")
        job = await session.get(IndexJob, job_id)
        if job is None or job.status != "running" or job.worker_id != _WORKER_ID:
            return
        heartbeat = asyncio.create_task(_heartbeat(job_id))
        try:
            if job.kind == "embed":
                await _run_embed_job(session, job)
            else:
                await _run_ingest_job(session, job)
        except BillingUnavailable as exc:
            # 同进程所有消费协程共享冷却期。保留已提交的游标，欠费不耗尽文件重试次数。
            _billing_paused_until = time.monotonic() + settings.index_billing_retry_seconds
            logger.warning("模型服务欠费，暂停索引 %s 秒", settings.index_billing_retry_seconds)
            await session.rollback()
            job = await session.get(IndexJob, job_id, with_for_update=True)
            if job and job.worker_id == _WORKER_ID and job.status == "running":
                job.attempts = max(0, job.attempts - 1)
                await _fail_job(session, job, f"索引暂停：{exc}", retry=True)
        except DocumentParseError as exc:
            # 解析错误属于确定性失败，不重试；先回滚当前事务再落失败状态
            await session.rollback()
            job = await session.get(IndexJob, job_id)
            if job is not None:
                if isinstance(exc, SourceChangedError) and not (job.cursor or {}).get("ocr_only"):
                    # 已提交的旧检查点也一并撤销，不改原件，不用新内容替换审核指纹。
                    await _delete_file_chunks(session, job.file_id)
                    await session.execute(delete(DocumentPage).where(DocumentPage.file_id == job.file_id))
                    file = await session.get(FileAsset, job.file_id)
                    if file is not None:
                        file.pages_done = file.pages_total = file.chunks_count = file.ocr_needed = 0
                    job.cursor, job.progress = {}, {}
                await _fail_job(session, job, str(exc), retry=False)
        except Exception as exc:
            logger.exception("索引任务 %s 失败", job_id)
            await session.rollback()
            job = await session.get(IndexJob, job_id)
            if job is not None:
                await _fail_job(session, job, f"索引失败：{exc}", retry=True)
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)


_worker_tasks: list[asyncio.Task] = []
_stop_event: asyncio.Event | None = None


async def _worker_loop(stop_event: asyncio.Event) -> None:
    """后台 worker 主循环：抢任务、执行、空闲轮询。"""
    while not stop_event.is_set():
        try:
            async with AsyncSessionLocal() as session:
                job_id = await claim_job(session)
            if job_id is not None:
                await run_job(job_id)
                continue
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("worker 循环异常")
        try:
            await asyncio.wait_for(
                stop_event.wait(), timeout=max(0.2, settings.index_worker_poll_seconds)
            )
        except asyncio.TimeoutError:
            pass


async def start_workers() -> None:
    """启动后台索引 worker（随应用生命周期）。"""
    global _stop_event
    if not settings.index_worker_enabled or _worker_tasks:
        return
    _stop_event = asyncio.Event()
    for _ in range(max(1, settings.index_worker_concurrency)):
        _worker_tasks.append(asyncio.create_task(_worker_loop(_stop_event)))


async def stop_workers() -> None:
    """停止后台 worker，等待正在执行的任务安全退出。"""
    global _stop_event
    if _stop_event is not None:
        _stop_event.set()
    for task in _worker_tasks:
        task.cancel()
    if _worker_tasks:
        await asyncio.gather(*_worker_tasks, return_exceptions=True)
    _worker_tasks.clear()
    _stop_event = None


async def process_pending_jobs(max_jobs: int = 10) -> int:
    """测试/脚本用：同步消费当前待处理任务，返回处理数量。"""
    processed = 0
    while processed < max_jobs:
        async with AsyncSessionLocal() as session:
            job_id = await claim_job(session)
        if job_id is None:
            break
        await run_job(job_id)
        processed += 1
    return processed
