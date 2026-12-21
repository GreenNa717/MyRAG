"""入库与向量化：把已批准的文件切成分块并写入检索表。

当前切分策略（M1 占位实现，M2 会替换为 tree-sitter 语法树切分）：
  * 源码按空行与缩进边界做行级累积，尽量让一个函数不被切断；
  * 文档按行累积，优先在 Markdown 标题处断开；
  * 每块顶部强制拼接「项目 / 文件 / 符号或章节」上下文头，这是检索命中的关键。

所有分块都会带上 start_line / end_line，前端引用弹窗据此高亮源码位置。
"""

from __future__ import annotations

import asyncio
import io
import re
import zipfile
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.ai_client import ai_client
from app.core.config import settings
from app.models.entities import DocumentChunk, FileAsset, Project
from app.services.classify import decode_text

# 单块目标字符数与相邻块重叠字符数（与需求文档 8.2 一致）
CHUNK_TARGET = 700
CHUNK_OVERLAP = 60
# 单次送入向量化的文本条数
EMBED_BATCH = 16
# 识别函数/类声明的简易正则，用于给分块打标签
_SYMBOL_RE = re.compile(
    r"^\s*(?:async\s+)?(?:def|class|function|func|public|private|protected)\s+([A-Za-z_][\w]*)",
    re.MULTILINE,
)
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")


def resolve_source_path(file: FileAsset) -> Path:
    """按文件来源还原它在磁盘上的位置。"""
    root = settings.nas_root_path if file.source_type == "nas_scan" else settings.upload_root_path
    return (root / file.relative_path).resolve()


async def read_file_text(file: FileAsset) -> str | None:
    """读取文件正文（异步包装，避免大文件阻塞事件循环）。

    三种情况：
      1. 来自压缩包 —— 回到包内按条目名读取；
      2. NAS 扫描 —— 从 NAS 只读目录读；
      3. 网页投递 —— 从上传暂存区读。
    """
    if file.origin_archive:
        return await asyncio.to_thread(_read_from_archive, file)
    path = resolve_source_path(file)
    if not path.exists():
        return None
    raw = await asyncio.to_thread(path.read_bytes)
    return decode_text(raw)


def _read_from_archive(file: FileAsset) -> str | None:
    """从原始 zip 包中取出某个条目的文本内容。

    网页投递的包在上传暂存区，NAS 扫描的包在只读挂载区，按来源选根目录。
    """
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
                return decode_text(fh.read())
    except (KeyError, zipfile.BadZipFile, OSError):
        return None


def _build_header(project: Project, file: FileAsset, symbol: str | None, start: int, end: int) -> str:
    """构造分块上下文头。检索命中后，用户第一眼看到的就是这几行。"""
    if file.doc_type == "code":
        loc = f"L{start}-L{end}"
        symbol_line = f"[符号] {symbol}" if symbol else "[符号] 文件片段"
        return (
            f"[项目] {project.name}\n"
            f"[文件] {file.relative_path} ({loc})\n"
            f"{symbol_line}\n"
            + "-" * 40
        )
    page = f" (第{start}行起)" if start else ""
    section = f"[章节] {symbol}" if symbol else "[章节] 正文"
    return (
        f"[项目] {project.name}\n"
        f"[文档] {file.file_name}{page}\n"
        f"{section}\n"
        + "-" * 40
    )


def _split_lines(text: str, file: FileAsset) -> list[tuple[int, int, str | None, str]]:
    """把正文切成 (起始行, 结束行, 符号/章节名, 块文本) 列表。

    实现要点：按行累积到目标长度再断开，并保留少量重叠行，避免答案被切成两半。
    """
    lines = text.splitlines()
    if not lines:
        return []

    blocks: list[tuple[int, int, str | None, str]] = []
    buf: list[str] = []
    buf_start = 1
    buf_len = 0

    def flush(end_line: int) -> None:
        nonlocal buf, buf_len
        if not buf:
            return
        chunk_text = "\n".join(buf).strip()
        if chunk_text:
            symbol = _detect_symbol(chunk_text, file)
            blocks.append((buf_start, end_line, symbol, chunk_text))
        # 保留尾部若干行做重叠
        keep: list[str] = []
        keep_len = 0
        for line in reversed(buf):
            keep.insert(0, line)
            keep_len += len(line) + 1
            if keep_len >= CHUNK_OVERLAP:
                break
        buf = keep
        buf_len = keep_len

    for idx, line in enumerate(lines, start=1):
        is_boundary = False
        if file.doc_type == "code":
            # 代码：遇到新的顶层定义或空行后跟新定义时断开更自然
            is_boundary = bool(_SYMBOL_RE.match(line)) and buf_len > CHUNK_TARGET * 0.6
        else:
            is_boundary = bool(_HEADING_RE.match(line)) and buf_len > CHUNK_TARGET * 0.6

        if is_boundary and buf_len >= CHUNK_TARGET * 0.6:
            flush(idx - 1)
            buf_start = idx

        if not buf:
            buf_start = idx
        buf.append(line)
        buf_len += len(line) + 1

        if buf_len >= CHUNK_TARGET:
            flush(idx)

    flush(len(lines))
    return blocks


def _detect_symbol(chunk_text: str, file: FileAsset) -> str | None:
    """给分块打标签：源码取第一个函数/类名，文档取第一个标题。"""
    if file.doc_type == "code":
        m = _SYMBOL_RE.search(chunk_text)
        return m.group(1) if m else None
    for line in chunk_text.splitlines():
        m = _HEADING_RE.match(line)
        if m:
            return m.group(2).strip()
    return None


async def ingest_file(session: AsyncSession, file: FileAsset, project: Project) -> int:
    """对单个文件做切分 + 向量化 + 入库，返回写入的分块数。

    失败时把文件标为 FAILED 并记录原因，不抛异常，避免拖垮整批任务。
    """
    text = await read_file_text(file)
    if text is None:
        file.index_status = "FAILED"
        file.error_msg = "无法读取文件内容（路径不存在或压缩包条目缺失）"
        return 0

    blocks = _split_lines(text, file)
    if not blocks:
        file.index_status = "FAILED"
        file.error_msg = "文件为空或无可切分内容"
        return 0

    payloads = [
        _build_header(project, file, symbol, start, end) + "\n" + chunk_text
        for start, end, symbol, chunk_text in blocks
    ]

    # 重新入库前先清掉旧分块，保证同一文件不会留下重复结果
    await session.execute(delete(DocumentChunk).where(DocumentChunk.file_id == file.id))

    vectors: list[list[float]] = []
    for i in range(0, len(payloads), EMBED_BATCH):
        vectors.extend(await ai_client.embed(payloads[i : i + EMBED_BATCH]))

    for idx, ((start, end, symbol, _raw), content, vector) in enumerate(
        zip(blocks, payloads, vectors, strict=False)
    ):
        session.add(
            DocumentChunk(
                project_id=project.id,
                file_id=file.id,
                chunk_index=idx,
                doc_type="code" if file.doc_type == "code" else file.doc_type,
                language=file.language,
                symbol_name=symbol,
                start_line=start if file.doc_type == "code" else None,
                end_line=end if file.doc_type == "code" else None,
                page_num=None,
                content=content,
                embedding=vector,
            )
        )

    file.index_status = "READY"
    file.error_msg = None
    file.content_metrics = {
        **(file.content_metrics or {}),
        "lines": text.count("\n") + 1,
        "chars": len(text),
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
