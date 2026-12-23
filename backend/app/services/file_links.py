"""用报告正文与源码符号、注释建立双向导航，关联本身不作为回答证据。"""

from __future__ import annotations

import asyncio
import re
import uuid
from collections import defaultdict

from sqlalchemy import delete, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.lexical import chunk_body
from app.models.entities import DocumentChunk, FileAsset, FileLink, Project
from app.services.file_versions import latest_version, source_scope

REPORT_TYPES = ("report", "rule", "ppt")
_IDENT = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]{2,}")
_CJK = re.compile(r"[\u3400-\u9fff]{4,}")
_GENERIC = {"main", "init", "__init__", "test", "run", "data", "self", "true", "false", "none", "return"}
_DEFINITION = re.compile(r"\b(?:def|class|function|func)\s+([A-Za-z_]\w*)")
_NUMBER = re.compile(r"(?<![\w.])\d+\.\d+|(?<![\w.])\d{3,}", re.ASCII)
_MAX_ANCHORS = 24


def _terms(line: str) -> set[str]:
    """英文按完整标识符匹配，中文按连续四字匹配，避免依赖中文分词服务。"""
    words = {w.lower() for w in _IDENT.findall(line)} - _GENERIC
    for phrase in _CJK.findall(line):
        words.update(phrase[i:i + 4] for i in range(len(phrase) - 3))
    return words


def _location(chunk, offset: int, line: str, symbol: str | None = None) -> dict:
    return {"chunk_id": str(chunk.id), "line": chunk.start_line + offset if chunk.start_line else None,
            "page": chunk.page_start or chunk.page_num, "section": (chunk.section_path or "")[:120],
            "symbol": symbol, "excerpt": line[:180]}


class _CodeIndex:
    """按符号、文件名和技术词倒排。仅保存定位短句，跳过大量文件共有的词。"""

    def __init__(self):
        self.names = defaultdict(list)
        self.words = defaultdict(list)
        self.locations = []

    def add(self, chunk) -> None:
        body = chunk_body(chunk.content)
        if not chunk.chunk_index:
            self.names[chunk.file_name.lower()].append((chunk.file_id, _location(chunk, 0, body.split("\n", 1)[0])))
        symbol = (chunk.symbol_name or "").split(" (")[0]
        for offset, line in enumerate(body.splitlines()):
            terms = _terms(line)
            match = _DEFINITION.search(line)
            name = match.group(1) if match else symbol if symbol and symbol in line else None
            if not terms or not (name or _CJK.search(line) or any(c.isupper() for c in line) or "_" in line):
                continue
            idx = len(self.locations)
            self.locations.append((chunk.file_id, _location(chunk, offset, line, name or symbol or None),
                                   (name or "").lower(), set(_NUMBER.findall(line))))
            for word in terms:
                if len(self.words[word]) <= 64:
                    self.words[word].append(idx)

    def matches(self, line: str):
        for token in re.findall(r"[\w.-]+\.[a-zA-Z0-9]+", line):
            for file_id, loc in self.names.get(token.lower(), ()):
                yield file_id, loc, 0.91, f"正文提到 {token}"
        hits = defaultdict(set)
        for term in _terms(line):
            ids = self.words.get(term, ())
            if len(ids) <= 64:
                for idx in ids:
                    hits[idx].add(term)
        numbers = set(_NUMBER.findall(line))
        for idx, shared in hits.items():
            file_id, loc, symbol, values = self.locations[idx]
            if symbol and symbol in shared:
                yield file_id, loc, 0.99, f"正文引用符号 {loc['symbol']}"
            elif numbers & values:
                yield file_id, loc, 0.94, f"术语与参数 {sorted(numbers & values)[0]} 一致"
            elif numbers and values:
                # 两端都有数值却完全不同，不能仅凭重叠的中文词组推荐旧参数。
                continue
            elif len(shared) >= 2 or any(len(w) >= 6 and '_' in w for w in shared):
                yield file_id, loc, 0.78, "正文与源码含相同技术词"


async def refresh_project_links(session: AsyncSession, project_id: uuid.UUID, changed: FileAsset | None = None) -> int:
    """发布后只比较变更文件与另一类资料。按项目串行，避免两名 worker 同时建边。"""
    await session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                          {"key": f"myrag.links.{project_id}"})
    remove = delete(FileLink).where(FileLink.relation_type == "companion")
    chunks = (select(DocumentChunk.id, DocumentChunk.file_id, FileAsset.file_name, DocumentChunk.content,
                     DocumentChunk.symbol_name, DocumentChunk.start_line, DocumentChunk.section_path,
                     DocumentChunk.page_num, DocumentChunk.page_start, DocumentChunk.chunk_index)
              .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
              .where(FileAsset.project_id == project_id, DocumentChunk.project_id == project_id,
                     latest_version(ready=True)).order_by(DocumentChunk.file_id, DocumentChunk.chunk_index))
    codes = chunks.where(FileAsset.doc_type == "code")
    reports = chunks.where(FileAsset.doc_type.in_(REPORT_TYPES))
    if changed is not None:
        if changed.doc_type == "code":
            codes = codes.where(FileAsset.id == changed.id)
        else:
            reports = reports.where(FileAsset.id == changed.id)
        remove = remove.where(or_(FileLink.report_file_id == changed.id, FileLink.code_file_id == changed.id))
    else:
        remove = remove.where(FileLink.report_file_id.in_(select(FileAsset.id).where(FileAsset.project_id == project_id)))
    await session.execute(remove)
    if not await session.scalar(reports.with_only_columns(DocumentChunk.id).order_by(None).limit(1)):
        return 0
    index = _CodeIndex()
    async for row in await session.stream(codes.execution_options(yield_per=128)):
        index.add(row)
    if not index.names and not index.locations:
        return 0

    pairs = defaultdict(dict)
    async for row in await session.stream(reports.execution_options(yield_per=128)):
        for offset, line in enumerate(chunk_body(row.content).splitlines()):
            for code_id, target, score, reason in index.matches(line):
                entries = pairs[row.file_id, code_id]
                key = (str(row.id), target["chunk_id"], target["line"])
                if key in entries and entries[key]["confidence"] >= score:
                    continue
                entries[key] = {"report": _location(row, offset, line), "code": target,
                                "confidence": score, "reason": reason}
                if len(entries) > _MAX_ANCHORS:
                    del entries[min(entries, key=lambda k: entries[k]["confidence"])]
    for (report_id, code_id), entries in pairs.items():
        anchors = sorted(entries.values(), key=lambda a: -a["confidence"])
        session.add(FileLink(report_file_id=report_id, code_file_id=code_id, anchors=anchors,
                             confidence=anchors[0]["confidence"], reason=anchors[0]["reason"]))
    await session.flush()
    return len(pairs)


async def related_files(session: AsyncSession, project_id: uuid.UUID, allowed: list[str] | None,
                        file_id: uuid.UUID | None = None, chunk_id: uuid.UUID | None = None) -> dict:
    """两个端点都须是同项目内有权限的当前已发布版，旧边不能泄露已撤权的资料。"""
    report, code = aliased(FileAsset), aliased(FileAsset)
    stmt = (select(FileLink, report.file_name, code.file_name, report.doc_type).select_from(FileLink)
            .join(report, report.id == FileLink.report_file_id).join(code, code.id == FileLink.code_file_id)
            .join(Project, Project.id == report.project_id)
            .where(Project.id == project_id, Project.status.in_(("draft", "archived")), code.project_id == project_id,
                   latest_version(report, ready=True), latest_version(code, ready=True),
                   source_scope(allowed, report), source_scope(allowed, code))
            .order_by(FileLink.confidence.desc(), report.file_name, code.file_name))
    if file_id:
        stmt = stmt.where(or_(FileLink.report_file_id == file_id, FileLink.code_file_id == file_id))
    result = defaultdict(list)
    for link, report_name, code_name, report_type in await session.execute(stmt):
        for src, dst, origin, target, name, kind in (
            (link.report_file_id, link.code_file_id, "report", "code", code_name, "code"),
            (link.code_file_id, link.report_file_id, "code", "report", report_name, report_type),
        ):
            if file_id and src != file_id:
                continue
            for anchor in link.anchors:
                if chunk_id and anchor[origin]["chunk_id"] != str(chunk_id):
                    continue
                result[src].append({"id": str(dst), "file_name": name, "doc_type": kind,
                                    "relation": "源码" if kind == "code" else "报告",
                                    "confidence": anchor["confidence"], "reason": anchor["reason"], **anchor[target]})
                if not file_id:
                    break
    return result


async def _backfill() -> None:
    """升级旧库后显式运行，不在每次 API 启动时扫描所有资料。"""
    from app.core.db import AsyncSessionLocal, engine

    try:
        async with AsyncSessionLocal() as session:
            for pid in (await session.scalars(select(Project.id))).all():
                count = await refresh_project_links(session, pid)
                await session.commit()
                print(f"{pid} 已建立 {count} 组报告与源码关联")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_backfill())
