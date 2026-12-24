"""对比分析与专题规划共用的原文摘录。候选按集合和用途分别限量，展示时只引用可预览的正文。"""

from __future__ import annotations

import re
from collections import defaultdict

from sqlalchemy import case, func, select, union_all
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.lexical import match_word, normalize
from app.models.entities import DocumentChunk, FileAsset, Project
from app.services.file_links import REPORT_TYPES
from app.services.file_versions import latest_version, source_scope
from app.services.retrieval import SEARCHABLE_PROJECT_STATUS, RetrievalHit, SearchFilters, visible_chunks

# 这些短语同时用于数据库候选筛选和原句核对。指标需伴随数值，防止把口号当结果。
METHOD = re.compile(r"采用|基于|选用|通过.{1,32}实现|使用|利用|选取|引入|算法为|模型为")
RESULT = re.compile(r"耗时|用时|延迟|内存占用|吞吐量|准确率|召回率|精度|提升|降低|缩短|优于|节省|加速|减少")
RISK = re.compile(
    r"不一致|不统一|不稳定|不兼容|溢出|异常|崩溃|失败|误差过大|超时|否则|缺陷|局限|教训|不足|瓶颈|隐患|最大问题|务必|应避免|注意事项|注意[：:]"
)
_DEFINITION = re.compile(r"(?:async\s+)?(?:def|class|func|function|struct|interface)\s+([a-zA-Z_]\w*)")
_IMPORT_OR_COMMENT = re.compile(
    r"^(?:#|//|/\*|\*|--|import\b|from\s+\S+\s+import\b|(?:package|using|use)\s+\S+;?$)"
)
_STATEMENT = re.compile(r"\w\s*\(|\w\s*=(?!=)|^(?:return|yield|throw|raise|select)\b", re.IGNORECASE)


def comparable_project(allowed: list[str] | None):
    """选择器和对比请求使用相同的可见性条件，避免只凭集合 ID 读取不可见的资料。"""
    has_file = (
        select(FileAsset.id)
        .where(
            FileAsset.project_id == Project.id,
            latest_version(),
            source_scope(allowed),
        )
        .correlate(Project)
        .exists()
    )
    return Project.status.in_(SEARCHABLE_PROJECT_STATUS) & has_file


def citation(hit: RetrievalHit, excerpt: str, index: int) -> dict:
    """摘录保持为原文连续子串，另算其精确行号，不覆盖原分块的起止行。"""
    offset = hit.body.index(excerpt)
    line = hit.start_line + hit.body.count("\n", 0, offset) if hit.start_line else None
    return {**hit.to_citation(index), "snippet": excerpt, "line": line, "file_name": hit.file_name}


def code_excerpt(hit: RetrievalHit, words: tuple[str, ...] = ()) -> str:
    """优先引用命中的实现行。独立的注释、依赖导入和文件头不能证明代码可复用。"""
    lines = [
        line for s in hit.body.splitlines() if (line := s.strip()) and not _IMPORT_OR_COMMENT.match(line)
    ]
    statements = [
        line
        for line in lines
        if not line.startswith(('"', "'")) and (_DEFINITION.search(line) or _STATEMENT.search(line))
    ]
    if not statements:
        return ""
    symbol = (hit.symbol_name or "").split(" (")[0]
    if words:
        # 具名函数和类里的说明可解释其用途，但不能单凭文件级说明认定存在实现。
        for candidates in (statements, lines if symbol else []):
            for line in candidates:
                normalized = normalize(line)
                if any(match_word(word, normalized) == 1 for word in words):
                    return line[:200]
        return ""
    return next(
        (line for line in statements if _DEFINITION.search(line) or (symbol and symbol in line)),
        statements[0],
    )[:200]


def passages(hit: RetrievalHit):
    """保留连续文字和标点，短标题、文档头与 Markdown 标题不作为技术结论。"""
    for part in re.split(r"(?<=[。！？；;])|(?<![，、])\n", hit.body):
        text = re.sub(r"^(?:[-*•]|\d+[.)、])\s*", "", part.strip())
        if text and not text.startswith("#"):
            yield text


def observations(hit: RetrievalHit, key: str):
    """每个维度只收原句，不把需求或计划中的数字说成实际效果。"""
    if key == "implementation":
        if excerpt := code_excerpt(hit):
            yield excerpt
        return
    pattern = {"method": METHOD, "result": RESULT, "risk": RISK}[key]
    for text in passages(hit):
        if not 7 <= len(text) <= 240 or not pattern.search(text):
            continue
        if key == "result" and (
            not re.search(r"\d", text)
            or re.search(r"目标为|要求|预计|计划|不得|不超过|应达到|需低于|至少|预期", text)
        ):
            continue
        if key == "method" and (RISK.search(text) or re.search(r"要求|不得|禁止|需要|应当|计划", text)):
            continue
        yield text


async def project_samples(
    session: AsyncSession, ids: list[str], allowed: list[str] | None, *, risk_file_ids: set[str] | None = None
) -> dict[str, dict[str, list[tuple[RetrievalHit, str]]]]:
    """每集合每维度最多提取 8 个候选 ID，一次回表复查 READY、来源权限和版本。"""
    result = {pid: defaultdict(list) for pid in ids}
    if not ids or allowed == [] or (risk_file_ids is not None and not risk_file_ids):
        return result
    kinds = (
        {"risk": RISK}
        if risk_file_ids is not None
        else {"method": METHOD, "result": RESULT, "risk": RISK, "implementation": None}
    )
    # 与 chunk_body 一样跳过生成的集合名和标题，防止标题反复命中而挤掉真正的正文。
    content = DocumentChunk.content
    divider = "\n" + "-" * 40 + "\n"
    pos = func.strpos(content, divider)
    body = case(
        (content.startswith("[项目]") & (pos > 0), func.substr(content, pos + len(divider))), else_=content
    )
    queries = []
    for pid in ids:
        base = (
            select(DocumentChunk.id)
            .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
            .where(
                DocumentChunk.project_id == pid,
                FileAsset.project_id == pid,
                latest_version(ready=True),
                source_scope(allowed),
            )
        )
        if risk_file_ids is not None:
            # 先限定专题规划实际命中的文件，再取候选，避免同集合的其他文档占满名额。
            base = base.where(DocumentChunk.file_id.in_(risk_file_ids))
        for marker in kinds.values():
            if marker:
                stmt = base.where(FileAsset.doc_type.in_(REPORT_TYPES), body.op("~")(marker.pattern))
            else:
                stmt = base.where(FileAsset.doc_type == "code").order_by(DocumentChunk.symbol_name.is_(None))
            queries.append(stmt.order_by(DocumentChunk.file_id, DocumentChunk.chunk_index).limit(8))
    candidates = list(dict.fromkeys(await session.scalars(union_all(*queries))))
    visible = await visible_chunks(session, candidates, SearchFilters(project_ids=ids, source_ids=allowed))
    for cid in candidates:
        hit = visible.get(str(cid))
        if not hit:
            continue
        for key in kinds:
            if (key == "implementation") != (hit.doc_type == "code"):
                continue
            for excerpt in observations(hit, key):
                result[hit.project_id][key].append((hit, excerpt))
    return result
