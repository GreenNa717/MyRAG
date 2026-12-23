"""混合检索：关键词通道 + 向量通道 → RRF 融合 → 重排 → 阈值截断。

为什么两条通道都要：
  * 关键词通道擅长精确命中函数名、类名、章节号；
  * 向量通道擅长「意思相近但用词不同」的自然语言问题。
双路各取 Top-K，用倒数排名融合（RRF）合并，再交给 Reranker 精排，
低于阈值的结果直接丢弃，宁可说「没找到」也不编造。

扩展方式：新增一条召回通道，只要实现 `_search_xxx` 并在 `hybrid_retrieve`
的通道列表里加一项，RRF 会自动把它融合进来。
"""

from __future__ import annotations

import logging
import math
import uuid
from dataclasses import dataclass, field

from sqlalchemy import Select, case, false, func, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.ai_client import ai_client
from app.core.config import settings
from app.core.lexical import chunk_body, lexical_score, search_terms, terms
from app.models.entities import DocumentChunk, FileAsset, Project
from app.services.embedding_profiles import embed_texts, resolve_active_profile
from app.services.file_versions import latest_version
from app.services.vector_store import vector_store

logger = logging.getLogger("myrag.retrieval")

# 只在这些状态的项目里检索：待审核批次不参与问答
SEARCHABLE_PROJECT_STATUS = ("draft", "archived")


@dataclass(slots=True)
class SearchFilters:
    """检索时的结构化过滤条件，全部可选。"""

    year: int | None = None
    project_ids: list[str] = field(default_factory=list)
    doc_types: list[str] = field(default_factory=list)
    # 当前用户可见的数据源 id 列表；None 表示不限制，空列表表示无可见数据
    source_ids: list[str] | None = None
    # 显式限定某些数据源时，不把旧版未绑定来源的记录混入结果。
    include_unassigned: bool = True


@dataclass(slots=True)
class RetrievalHit:
    """一条命中结果，同时也是推给前端的引用角标数据源。"""

    chunk_id: str
    project_id: str
    project_name: str
    file_id: str
    file_name: str
    relative_path: str
    doc_type: str
    language: str | None
    symbol_name: str | None
    start_line: int | None
    end_line: int | None
    page_num: int | None
    page_start: int | None
    page_end: int | None
    section_path: str | None
    chunk_level: str
    content: str
    score: float = 0.0
    fused_score: float = 0.0
    # 历史重复文件的不同项目头会影响重排，选分数更高的一份作为引用。
    source_id: str | None = None
    file_hash: str = ""

    @property
    def body(self) -> str:
        return chunk_body(self.content)

    @property
    def snippet(self) -> str:
        """列表展示用短摘要：去掉上下文头，只留正文前 160 字。"""
        body = self.body.strip()
        return body[:160] + ("…" if len(body) > 160 else "")

    def to_citation(self, index: int) -> dict:
        """转成前端角标对象。字段名与 nas.md 的 SSE 协议保持一致。"""
        line_range = (
            f"L{self.start_line}-L{self.end_line}"
            if self.start_line and self.end_line
            else None
        )
        return {
            "index": index,
            "chunk_id": self.chunk_id,
            "project": self.project_name,
            "project_id": self.project_id,
            "source_id": self.source_id,
            "symbol_name": self.symbol_name,
            "doc_type": self.doc_type,
            "path": self.relative_path,
            "line_range": line_range,
            "page_num": self.page_num,
            # 大文档的精确位置：页码区间、章节路径与切片层级，便于前端展示与审计
            "page_start": self.page_start,
            "page_end": self.page_end,
            "section_path": self.section_path,
            "chunk_level": self.chunk_level,
            "snippet": self.snippet,
            "score": round(self.score, 3),
        }


def _apply_filters(stmt: Select, filters: SearchFilters) -> Select:
    """把结构化条件拼到查询上。项目状态与软删除在这里统一把关。"""
    stmt = stmt.where(
        FileAsset.project_id == DocumentChunk.project_id,
        latest_version(ready=True),
        Project.status.in_(SEARCHABLE_PROJECT_STATUS),
    )
    if filters.year is not None:
        stmt = stmt.where(Project.year == filters.year)
    if filters.project_ids:
        stmt = stmt.where(Project.id.in_(filters.project_ids))
    if filters.doc_types:
        stmt = stmt.where(DocumentChunk.doc_type.in_(filters.doc_types))
    if filters.source_ids is not None:
        if not filters.source_ids:
            stmt = stmt.where(false())
        else:
            scope = FileAsset.source_id.in_(filters.source_ids)
            if filters.include_unassigned:
                scope = or_(scope, FileAsset.source_id.is_(None))
            stmt = stmt.where(scope)
    return stmt


def _base_select() -> Select:
    """检索用基础查询：一次把分块、文件、项目三张表需要的字段全取回。"""
    return (
        select(
            DocumentChunk.id,
            DocumentChunk.content,
            DocumentChunk.doc_type,
            DocumentChunk.language,
            DocumentChunk.symbol_name,
            DocumentChunk.start_line,
            DocumentChunk.end_line,
            DocumentChunk.page_num,
            DocumentChunk.page_start,
            DocumentChunk.page_end,
            DocumentChunk.section_path,
            DocumentChunk.chunk_level,
            FileAsset.id.label("file_id"),
            FileAsset.source_id,
            FileAsset.sha256_hash,
            FileAsset.file_name,
            FileAsset.relative_path,
            Project.id.label("project_id"),
            Project.name.label("project_name"),
        )
        .join(FileAsset, FileAsset.id == DocumentChunk.file_id)
        .join(Project, Project.id == DocumentChunk.project_id)
    )


def _row_to_hit(row) -> RetrievalHit:
    """把 SQL 行映射成命中对象。"""
    return RetrievalHit(
        chunk_id=str(row.id),
        project_id=str(row.project_id),
        project_name=row.project_name,
        file_id=str(row.file_id),
        file_name=row.file_name,
        relative_path=row.relative_path,
        doc_type=row.doc_type,
        language=row.language,
        symbol_name=row.symbol_name,
        start_line=row.start_line,
        end_line=row.end_line,
        page_num=row.page_num,
        page_start=row.page_start,
        page_end=row.page_end,
        section_path=row.section_path,
        chunk_level=row.chunk_level or "page",
        content=row.content,
        source_id=str(row.source_id) if row.source_id else None,
        file_hash=row.sha256_hash,
    )


async def visible_chunks(
    session: AsyncSession, ids: list[uuid.UUID], filters: SearchFilters
) -> dict[str, RetrievalHit]:
    """向量回表、追问和历史引用共用本次可见范围，旧快照不能替代权限检查。"""
    if not ids:
        return {}
    stmt = _apply_filters(_base_select(), filters).where(DocumentChunk.id.in_(ids))
    return {str(row.id): _row_to_hit(row) for row in (await session.execute(stmt)).all()}


async def visible_chunk_ids(
    session: AsyncSession, ids: list[uuid.UUID], filters: SearchFilters
) -> set[uuid.UUID]:
    """历史列表只核对主键，避免长会话加载所有引用正文。"""
    visible: set[uuid.UUID] = set()
    stmt = _apply_filters(_base_select(), filters).with_only_columns(DocumentChunk.id, maintain_column_froms=True)
    for start in range(0, len(ids), 1000):
        visible.update(await session.scalars(stmt.where(DocumentChunk.id.in_(ids[start:start + 1000]))))
    return visible


async def matching_projects(session: AsyncSession, query: str, filters: SearchFilters) -> list[tuple[str, str]]:
    """仅查名字可能命中且本次有可见正文的项目，避免向对话引入范围外的名称。"""
    tokens = [t for t in search_terms(query) if len(t) >= 2 and not t.isdigit()]
    if not tokens:
        return []
    has_content = _apply_filters(
        select(DocumentChunk.id).join(FileAsset, FileAsset.id == DocumentChunk.file_id)
        .where(DocumentChunk.project_id == Project.id).correlate(Project), filters,
    ).exists()
    stmt = select(Project.id, Project.name).where(
        or_(*(Project.name.ilike(f"%{_escape_like(t)}%", escape="\\") for t in tokens)), has_content,
    ).order_by(Project.name, Project.id).limit(100)
    return [(str(pid), name) for pid, name in await session.execute(stmt)]


async def keyword_search(
    session: AsyncSession, query: str, filters: SearchFilters, limit: int
) -> list[RetrievalHit]:
    """中文词组走 pg_trgm 支持的 ILIKE，英文标识符再用已有 tsv 索引和位置排序。"""
    tokens = search_terms(query)
    if not tokens or limit <= 0:
        return []

    stmt = _apply_filters(_base_select(), filters)
    like_terms = [DocumentChunk.content.ilike(f"%{_escape_like(t)}%", escape="\\") for t in tokens]
    sql_score = sum(case((cond, min(6, len(word))), else_=0) for cond, word in zip(like_terms, tokens))
    # tokens 已限定为字母、数字、下划线与小数。tsquery 只用简单英文词，保留原标识符的精确匹配。
    latin = [t for t in tokens if t.isascii() and t.isalnum() and not t.isdigit()]
    if latin:
        tsv = literal_column("document_chunks.tsv")
        tsquery = func.to_tsquery("simple", " | ".join(latin))
        like_terms.append(tsv.bool_op("@@")(tsquery))
        sql_score = sql_score + func.ts_rank_cd(tsv, tsquery)
    stmt = (
        stmt.add_columns(sql_score.label("sql_score"))
        .where(or_(*like_terms))
        .order_by(sql_score.desc(), DocumentChunk.id)
        .limit(limit * 8)
    )

    rows = (await session.execute(stmt)).all()
    if not rows:
        return []

    words = terms(query)
    hits: list[RetrievalHit] = []
    for row in rows:
        hit = _row_to_hit(row)
        hit.score = lexical_score(words, hit.content)
        if hit.score > 0:
            hits.append(hit)

    hits.sort(key=lambda h: h.score, reverse=True)
    return hits[:limit]


async def vector_search(
    session: AsyncSession, query: str, filters: SearchFilters, limit: int
) -> list[RetrievalHit]:
    """向量通道：把检索委托给 VectorStore。

    * pgvector 可用时：数据库侧 HNSW 近似检索，SQL 完成过滤与排序；
    * 没有 pgvector 时：自动退回应用层余弦计算，功能可用但规模受限；
    * 查询向量使用数据库里当前 active 的模型档案，切换期间旧模型继续服务。
    """
    profile = await resolve_active_profile(session)
    try:
        query_vec = (await embed_texts(session, [query], profile=profile))[0]
    except Exception as exc:
        # 查询向量不可用时保留关键词召回，禁止拿模拟向量和真实模型结果比较。
        logger.warning("查询向量生成失败，暂用关键词检索：%s", exc)
        return []
    scored = await vector_store.search(
        session,
        query_vec,
        filters,
        limit,
        model=profile.model_key,
        dim=int(profile.dim),
    )
    if not scored:
        return []

    # 按返回顺序回表取完整元数据
    by_id = await visible_chunks(session, [uuid.UUID(cid) for cid, _ in scored], filters)

    hits: list[RetrievalHit] = []
    for chunk_id, score in scored:
        hit = by_id.get(chunk_id)
        if hit is None:
            continue
        hit.score = float(score)
        hits.append(hit)
    return hits[:limit]


def rrf_fuse(pools: list[list[RetrievalHit]], weights: list[float]) -> list[RetrievalHit]:
    """倒数排名融合。多路结果按名次而非原始分数合并，避免各通道量纲不同。"""
    k = settings.retrieval_rrf_k
    fused: dict[str, RetrievalHit] = {}
    scores: dict[str, float] = {}

    for pool, weight in zip(pools, weights, strict=False):
        for rank, hit in enumerate(pool, start=1):
            fused.setdefault(hit.chunk_id, hit)
            scores[hit.chunk_id] = scores.get(hit.chunk_id, 0.0) + weight / (k + rank)

    result = list(fused.values())
    for hit in result:
        hit.fused_score = scores[hit.chunk_id]
    result.sort(key=lambda h: h.fused_score, reverse=True)
    return result


async def hybrid_retrieve(
    session: AsyncSession, query: str, filters: SearchFilters | None = None, *, focus: str | None = None,
    limit: int | None = None, min_score: float | None = None, require_vector: bool = False,
) -> list[RetrievalHit]:
    """完整检索流程，返回已过滤低分噪音、可直接用于拼 Prompt 的命中列表。"""
    filters = filters or SearchFilters()
    if filters.source_ids == [] or not query.strip():
        return []

    # 追问时向量使用补全了主题的问题，关键词和精排聚焦本轮新增条件。
    keyword_hits = await keyword_search(session, focus or query, filters, settings.retrieval_top_k_keyword)
    vector_hits = await vector_search(session, query, filters, settings.retrieval_top_k_vector)
    if require_vector and not vector_hits:
        raise RuntimeError("查询向量没有返回候选，无法验证向量通道")

    fused = rrf_fuse(
        [vector_hits, keyword_hits],
        [settings.retrieval_rrf_weight_vector, settings.retrieval_rrf_weight_keyword],
    )
    # 取融合后的前若干条进入重排，控制耗时
    candidates = fused[: settings.retrieval_top_k_vector + settings.retrieval_top_k_keyword]
    if not candidates:
        return []

    rerank_scores = await ai_client.rerank(focus or query, [c.content for c in candidates])
    # 缺分数时不得把原始向量相似度当成精排分数使用。
    for i, hit in enumerate(candidates):
        score = rerank_scores[i] if i < len(rerank_scores) else 0.0
        hit.score = min(1.0, score) if math.isfinite(score) else 0.0

    threshold = settings.retrieval_rerank_min_score if min_score is None else min_score
    kept = [h for h in candidates if h.score > 0 and h.score >= threshold]
    kept.sort(key=lambda h: h.score, reverse=True)
    # 历史副本可能由不同版本的切分器生成。按文件选代表，保留该文件的多个不同片段。
    representatives: dict[tuple[str | None, str], str] = {}
    unique: list[RetrievalHit] = []
    for hit in kept:
        key = (hit.source_id, hit.file_hash or hit.file_id)
        if representatives.setdefault(key, hit.file_id) == hit.file_id:
            unique.append(hit)
    return unique[: settings.retrieval_final_top_n if limit is None else limit]


def _escape_like(token: str) -> str:
    """转义 LIKE 通配符，避免用户输入 % 或 _ 时把查询变成全表扫描。"""
    return token.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
