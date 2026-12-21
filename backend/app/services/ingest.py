"""入库与向量化：把已批准的文件切成分块并写入检索表。

双轨切分（M2）：
  * 源码 → `code_splitter.split_code`，tree-sitter 按函数/类切，保留行号与符号名；
  * 文档 → `parsers.parse_document`，PDF 按页、Word 按章节、PPT 按幻灯片，
    保留页码与章节标题；
  * 其他纯文本（.md / .txt / .tex …）→ 按 Markdown 标题与长度累积切分。

所有分块都会在正文前拼接「项目 / 文件 / 符号或页码」上下文头，这是检索命中的关键；
引用弹窗依赖 start_line / end_line / page_num 三个字段来定位原文。
"""

from __future__ import annotations

import asyncio
import re
import zipfile
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.ai_client import ai_client
from app.core.config import settings
from app.models.entities import DocumentChunk, FileAsset, Project
from app.services.classify import decode_text
from app.services.code_splitter import split_code
from app.services.parsers import DocumentParseError, parse_document

# 纯文本切分的单块目标字符数与重叠字符数（与 nas.md 8.2 一致）
CHUNK_TARGET = 700
CHUNK_OVERLAP = 60
# 单次送入向量化的文本条数
EMBED_BATCH = 16
# 纯文本切分时用于识别章节标题的正则
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")


@dataclass(slots=True)
class ChunkDraft:
    """切片草稿：切分阶段产出，向量化阶段只关心 text 与位置信息。"""

    text: str
    symbol: str | None = None
    start_line: int | None = None
    end_line: int | None = None
    page_num: int | None = None


def resolve_source_path(file: FileAsset) -> Path:
    """按文件来源还原它在磁盘上的位置。"""
    root = settings.nas_root_path if file.source_type == "nas_scan" else settings.upload_root_path
    return (root / file.relative_path).resolve()


async def read_file_bytes(file: FileAsset) -> bytes | None:
    """读取文件原始字节（异步包装，避免大文件阻塞事件循环）。

    三种情况：
      1. 来自压缩包 —— 回到包内按条目名读取；
      2. NAS 扫描 —— 从 NAS 只读目录读；
      3. 网页投递 —— 从上传暂存区读。
    """
    if file.origin_archive:
        return await asyncio.to_thread(_read_bytes_from_archive, file)
    path = resolve_source_path(file)
    if not path.exists():
        return None
    return await asyncio.to_thread(path.read_bytes)


def _read_bytes_from_archive(file: FileAsset) -> bytes | None:
    """从原始 zip 包中取出某个条目的字节流。"""
    root = settings.upload_root_path if file.source_type == "web_upload" else settings.nas_root_path
    archive_path = (root / file.origin_archive).resolve()
    if not archive_path.exists():
        return None
    member = file.relative_path
    if file.origin_archive and member.startswith(file.origin_archive + "/"):
        member = member[len(file.origin_archive) + 1 :]
    try:
        with zipfile.ZipFile(archive_path) as zf:
            with zf.open(member) as fh:
                return fh.read()
    except (KeyError, zipfile.BadZipFile, OSError):
        return None


def _build_header(
    project: Project,
    file: FileAsset,
    *,
    symbol: str | None = None,
    start_line: int | None = None,
    end_line: int | None = None,
    page_num: int | None = None,
) -> str:
    """构造分块上下文头。检索命中后，用户第一眼看到的就是这几行。"""
    if file.doc_type == "code":
        loc = f"L{start_line}-L{end_line}" if start_line and end_line else "全文"
        symbol_line = f"[符号] {symbol}" if symbol else "[符号] 文件片段"
        return (
            f"[项目] {project.name}\n"
            f"[文件] {file.relative_path} ({loc})\n"
            f"{symbol_line}\n"
            + "-" * 40
        )

    page = f" (第{page_num}页)" if page_num else ""
    section = f"[章节] {symbol}" if symbol else "[章节] 正文"
    return (
        f"[项目] {project.name}\n"
        f"[文档] {file.file_name}{page}\n"
        f"{section}\n"
        + "-" * 40
    )


def _split_plain_text(text: str) -> list[ChunkDraft]:
    """纯文本切分：按行累积到目标长度，优先在 Markdown 标题处断开。

    用于 .md / .txt / .tex 这类没有分页信息、也不需要二进制解析的文档。
    """
    lines = text.splitlines()
    if not lines:
        return []

    drafts: list[ChunkDraft] = []
    buffer: list[str] = []
    buffer_start = 1
    buffer_len = 0

    def flush(end_line: int) -> None:
        nonlocal buffer, buffer_len
        if not buffer:
            return
        body = "\n".join(buffer).strip()
        if body:
            drafts.append(
                ChunkDraft(
                    text=body,
                    symbol=_detect_heading(body),
                    start_line=buffer_start,
                    end_line=end_line,
                )
            )
        # 保留尾部若干行做重叠
        keep: list[str] = []
        keep_len = 0
        for line in reversed(buffer):
            keep.insert(0, line)
            keep_len += len(line) + 1
            if keep_len >= CHUNK_OVERLAP:
                break
        buffer = keep
        buffer_len = keep_len

    for index, line in enumerate(lines, start=1):
        is_boundary = bool(_HEADING_RE.match(line)) and buffer_len > CHUNK_TARGET * 0.6
        if is_boundary:
            flush(index - 1)
            buffer_start = index

        if not buffer:
            buffer_start = index
        buffer.append(line)
        buffer_len += len(line) + 1

        if buffer_len >= CHUNK_TARGET:
            flush(index)

    flush(len(lines))
    return drafts


def _detect_heading(text: str) -> str | None:
    """给纯文本片段打章节标签：取片段里第一个 Markdown 标题。"""
    for line in text.splitlines():
        match = _HEADING_RE.match(line)
        if match:
            return match.group(2).strip()[:120]
    return None


async def _build_drafts(file: FileAsset, raw: bytes) -> list[ChunkDraft]:
    """按文件类型选择切分策略，产出切片草稿。

    源码优先走语法树，文档优先走格式解析，其余按纯文本处理。
    解析失败抛 DocumentParseError，由调用方标记 FAILED。
    """
    if file.doc_type == "code":
        source = decode_text(raw)
        blocks = await asyncio.to_thread(split_code, source, file.language)
        return [
            ChunkDraft(
                text=block.text,
                symbol=block.symbol,
                start_line=block.start_line,
                end_line=block.end_line,
            )
            for block in blocks
        ]

    # 文档类：先尝试结构化解析（PDF / docx / pptx）
    parsed = await asyncio.to_thread(parse_document, file.file_name, raw)
    if parsed is not None:
        return [
            ChunkDraft(text=block.text, symbol=block.section, page_num=block.page_num)
            for block in parsed
        ]

    # 纯文本：解码后按标题与长度切
    return await asyncio.to_thread(_split_plain_text, decode_text(raw))


async def ingest_file(session: AsyncSession, file: FileAsset, project: Project) -> int:
    """对单个文件做切分 + 向量化 + 入库，返回写入的分块数。

    失败时把文件标为 FAILED 并记录原因，不抛异常，避免拖垮整批任务。
    """
    raw = await read_file_bytes(file)
    if raw is None:
        file.index_status = "FAILED"
        file.error_msg = "无法读取文件内容（路径不存在或压缩包条目缺失）"
        return 0
    if not raw:
        file.index_status = "FAILED"
        file.error_msg = "文件为空"
        return 0

    try:
        drafts = await _build_drafts(file, raw)
    except DocumentParseError as exc:
        file.index_status = "FAILED"
        file.error_msg = str(exc)[:500]
        return 0

    if not drafts:
        file.index_status = "FAILED"
        file.error_msg = "文件里没有可切分的内容"
        return 0

    payloads = [
        _build_header(
            project,
            file,
            symbol=draft.symbol,
            start_line=draft.start_line,
            end_line=draft.end_line,
            page_num=draft.page_num,
        )
        + "\n"
        + draft.text
        for draft in drafts
    ]

    # 重新入库前先清掉旧分块，保证同一文件不会留下重复结果
    await session.execute(delete(DocumentChunk).where(DocumentChunk.file_id == file.id))

    vectors: list[list[float]] = []
    for i in range(0, len(payloads), EMBED_BATCH):
        vectors.extend(await ai_client.embed(payloads[i : i + EMBED_BATCH]))

    for idx, (draft, content, vector) in enumerate(
        zip(drafts, payloads, vectors, strict=False)
    ):
        session.add(
            DocumentChunk(
                project_id=project.id,
                file_id=file.id,
                chunk_index=idx,
                doc_type=file.doc_type,
                language=file.language,
                symbol_name=draft.symbol,
                start_line=draft.start_line,
                end_line=draft.end_line,
                page_num=draft.page_num,
                content=content,
                embedding=vector,
            )
        )

    file.index_status = "READY"
    file.error_msg = None
    file.content_metrics = {
        **(file.content_metrics or {}),
        "bytes": len(raw),
        "chunks": len(payloads),
    }
    return len(payloads)


async def ingest_project(session_factory: async_sessionmaker[AsyncSession], project_id: str) -> int:
    """对某个项目下所有待处理文件执行入库。

    用独立会话运行，供 FastAPI BackgroundTasks 调用，互不干扰请求事务。
    """
    total = 0
    async with session_factory() as session:
        project = await session.get(Project, project_id)
        if project is None:
            return 0

        rows = (
            await session.execute(
                select(FileAsset).where(
                    FileAsset.project_id == project.id,
                    FileAsset.is_deleted.is_(False),
                    FileAsset.index_status.in_(("PENDING", "FAILED")),
                )
            )
        ).scalars().all()

        for file in rows:
            file.index_status = "PARSING"
            await session.commit()
            try:
                total += await ingest_file(session, file, project)
            except Exception as exc:  # 单文件失败不影响其余文件
                file.index_status = "FAILED"
                file.error_msg = f"入库失败：{exc}"[:500]
            await session.commit()

    return total
