"""向量库抽象与 PostgreSQL/pgvector 实现。

设计目标：
  * 业务层只调用 upsert / search，不关心底层是 pgvector 还是应用层回退；
  * 分块文本与向量分离存储（document_chunks vs chunk_embeddings），
    换 embedding 模型时只需重新嵌入，不用重切文本；
  * 装好 pgvector 后自动建表、建 HNSW 索引，检索下推到数据库；
  * 没有 pgvector 的环境（例如本机开发库）自动退回应用层余弦计算，
    分批遍历所有授权向量，内存只保留当前批和 Top-K。
"""

from __future__ import annotations

import logging
import re
from typing import Any

import numpy as np
from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.db import engine
from app.models.entities import ChunkEmbedding

logger = logging.getLogger("myrag.vector")

# 合法的表名前缀，防止配置注入
_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _vector_literal(vector: list[float]) -> str:
    """把浮点数组转成 pgvector 接受的文本格式：[0.1,0.2,...]。"""
    return "[" + ",".join(f"{float(x):.7g}" for x in vector) + "]"


class VectorStore:
    """向量存储门面。"""

    def __init__(self, backend: str | None = None) -> None:
        self.backend = (backend or settings.vector_backend or "pg").strip().lower()
        self._mode: str | None = None
        # 维度 -> 向量表名：不同维度的模型各自使用独立表，切换模型时互不干扰
        self._tables: dict[int, str] = {}
        self._prefix = (
            settings.vector_table_prefix
            if _IDENT_RE.match(settings.vector_table_prefix or "")
            else "chunk_vectors"
        )

    # ------------------------------------------------------------------
    # 能力探测与建表
    # ------------------------------------------------------------------
    async def detect(self, session: AsyncSession | None = None) -> str:
        """探测当前环境是否具备 pgvector，返回 pgvector | fallback。"""
        if self._mode is not None:
            return self._mode
        if self.backend != "pg":
            self._mode = "fallback"
            return self._mode
        try:
            async with engine.connect() as conn:
                await conn.execution_options(isolation_level="AUTOCOMMIT")
                try:
                    await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
                except Exception:
                    # 没有安装 pgvector 时 CREATE EXTENSION 会失败，直接走回退
                    pass
                result = await conn.execute(
                    text("SELECT 1 FROM pg_extension WHERE extname = 'vector'")
                )
                self._mode = "pgvector" if result.first() else "fallback"
        except Exception as exc:
            logger.warning("探测 pgvector 失败，使用应用层回退：%s", exc)
            self._mode = "fallback"
        return self._mode

    async def ensure(self, session: AsyncSession | None = None, dim: int | None = None) -> str:
        """确保指定维度的向量表与索引存在，返回当前模式。"""
        mode = await self.detect(session)
        if mode != "pgvector":
            return mode
        dim = int(dim or settings.ai_embed_dim)
        table = f"{self._prefix}_{dim}"
        if self._tables.get(dim) == table:
            return mode
        try:
            async with engine.begin() as conn:
                await conn.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                                   {"key": f"myrag.vector.{table}"})
                await conn.execute(
                    text(
                        f"""
                        CREATE TABLE IF NOT EXISTS {table} (
                            chunk_id UUID NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
                            model VARCHAR(160) NOT NULL,
                            embedding vector({dim}) NOT NULL,
                            PRIMARY KEY (chunk_id, model)
                        )
                        """
                    )
                )
                # 从数组模式首次切换时保留原数组，按模型和维度补齐物理向量。
                await conn.execute(text(f"""
                    INSERT INTO {table} (chunk_id, model, embedding)
                    SELECT e.chunk_id, e.model, e.embedding::vector
                    FROM chunk_embeddings e
                    WHERE e.dim = :dim AND e.embedding IS NOT NULL
                    ON CONFLICT (chunk_id, model) DO NOTHING
                """), {"dim": dim})
                await conn.execute(
                    text(
                        f"CREATE INDEX IF NOT EXISTS idx_{table}_hnsw "
                        f"ON {table} USING hnsw (embedding vector_cosine_ops) "
                        f"WITH (m = {int(settings.vector_hnsw_m)}, "
                        f"ef_construction = {int(settings.vector_hnsw_ef_construction)})"
                    )
                )
        except Exception as exc:
            raise RuntimeError(f"无法初始化 {table}，请检查扩展、维度和写入权限") from exc
        self._tables[dim] = table
        return mode

    # ------------------------------------------------------------------
    # 写入与删除
    # ------------------------------------------------------------------
    async def upsert(
        self,
        session: AsyncSession,
        items: list[dict[str, Any]],
        *,
        model: str | None = None,
        dim: int | None = None,
    ) -> None:
        """批量写入分块向量。items: [{chunk_id, vector}]。

        同时写入 chunk_embeddings 元数据；pgvector 模式下向量本体写入动态表，
        回退模式下向量本体写入 chunk_embeddings.embedding。
        """
        if not items:
            return
        model = model or settings.embedding_model_key
        dim = int(dim or settings.ai_embed_dim)
        mode = await self.ensure(session, dim)

        # 1) 元数据表：记录该分块已用哪个模型嵌入
        metadata_rows = [
            {
                "chunk_id": item["chunk_id"],
                "model": model,
                "dim": dim,
                "embedding": None if mode == "pgvector" else item["vector"],
            }
            for item in items
        ]
        stmt = pg_insert(ChunkEmbedding).values(metadata_rows)
        stmt = stmt.on_conflict_do_update(
            index_elements=["chunk_id", "model"],
            set_={
                "dim": stmt.excluded.dim,
                "embedding": stmt.excluded.embedding,
                "created_at": text("NOW()"),
            },
        )
        await session.execute(stmt)

        # 2) pgvector 模式：向量写入该维度的动态表
        if mode == "pgvector":
            table = self._tables.get(dim) or f"{self._prefix}_{dim}"
            await session.execute(
                text(f"""
                    INSERT INTO {table} (chunk_id, model, embedding)
                    VALUES (:chunk_id, :model, CAST(:vec AS real[])::vector)
                    ON CONFLICT (chunk_id, model) DO UPDATE SET embedding = EXCLUDED.embedding
                """),
                [{"chunk_id": item["chunk_id"], "model": model, "vec": item["vector"]} for item in items],
            )

    # ------------------------------------------------------------------
    # 检索
    # ------------------------------------------------------------------
    def _filter_conditions(
        self, filters: Any, params: dict[str, Any]
    ) -> tuple[list[str], list[str]]:
        """根据检索过滤条件生成 SQL 条件与需要的 JOIN。

        约定 filters 对象至少有 year / project_ids / doc_types / source_ids 四个属性。
        source_ids 为 None 表示不限制；为空列表表示无可见数据源（直接返回空）。
        """
        conditions: list[str] = [
            "f.is_deleted = FALSE",
            "f.project_id = c.project_id",
            "f.index_status = 'READY'",
            # 与 file_versions.latest_version(ready=True) 保持一致，先排除历史版再取 Top-K。
            "NOT EXISTS (SELECT 1 FROM files n WHERE NOT n.is_deleted AND n.index_status = 'READY' "
            "AND COALESCE(n.version_group,n.id) = COALESCE(f.version_group,f.id) AND n.version_no > f.version_no)",
            "p.status IN ('draft', 'archived')",
        ]
        joins: list[str] = []
        year = getattr(filters, "year", None)
        if year is not None:
            conditions.append("p.year = :year")
            params["year"] = int(year)
        project_ids = getattr(filters, "project_ids", None) or []
        if project_ids:
            conditions.append("c.project_id = ANY(CAST(:project_ids AS uuid[]))")
            params["project_ids"] = [str(x) for x in project_ids]
        doc_types = getattr(filters, "doc_types", None) or []
        if doc_types:
            conditions.append("c.doc_type = ANY(:doc_types)")
            params["doc_types"] = [str(x) for x in doc_types]
        source_ids = getattr(filters, "source_ids", None)
        if source_ids is not None:
            if not source_ids:
                conditions.append("FALSE")
            else:
                scope = "f.source_id = ANY(CAST(:source_ids AS uuid[]))"
                if getattr(filters, "include_unassigned", True):
                    scope = f"({scope} OR f.source_id IS NULL)"
                conditions.append(scope)
                params["source_ids"] = [str(x) for x in source_ids]
        return conditions, joins

    async def search(
        self,
        session: AsyncSession,
        query_vector: list[float],
        filters: Any,
        limit: int,
        *,
        model: str | None = None,
        dim: int | None = None,
    ) -> list[tuple[str, float]]:
        """向量检索，返回 [(chunk_id, score)]，按相似度降序。"""
        if limit <= 0:
            return []
        model = model or settings.embedding_model_key
        dim = int(dim or settings.ai_embed_dim)
        mode = await self.ensure(session, dim)
        params: dict[str, Any] = {"model": model, "dim": dim, "limit": int(limit)}
        conditions, _ = self._filter_conditions(filters, params)
        where_sql = " AND ".join(conditions)

        if mode == "pgvector":
            table = self._tables.get(dim) or f"{self._prefix}_{dim}"
            params["q"] = _vector_literal(query_vector)
            sql = f"""
                SELECT c.id AS chunk_id,
                       1 - (v.embedding <=> CAST(:q AS vector)) AS score
                FROM {table} v
                JOIN document_chunks c ON c.id = v.chunk_id
                JOIN files f ON f.id = c.file_id
                JOIN projects p ON p.id = c.project_id
                WHERE v.model = :model AND {where_sql}
                ORDER BY v.embedding <=> CAST(:q AS vector)
                LIMIT :limit
            """
            await session.execute(text("SET LOCAL hnsw.iterative_scan = 'strict_order'"))
            rows = (await session.execute(text(sql), params)).all()
            if len(rows) < limit:
                # 极窄 ACL/项目范围可能在 HNSW 扫描预算耗尽前凑不满 K，按过滤后的精确距离补查。
                exact = sql.replace("ORDER BY v.embedding <=> CAST(:q AS vector)", "ORDER BY score DESC, c.id")
                rows = (await session.execute(text(exact), params)).all()
            return [(str(row.chunk_id), float(row.score)) for row in rows]

        batch = min(settings.vector_fallback_candidate_limit, 1024)
        sql = f"""
            SELECT c.id AS chunk_id, e.embedding AS embedding
            FROM chunk_embeddings e
            JOIN document_chunks c ON c.id = e.chunk_id
            JOIN files f ON f.id = c.file_id
            JOIN projects p ON p.id = c.project_id
            WHERE e.model = :model AND e.dim = :dim AND e.embedding IS NOT NULL
              AND {where_sql}
        """
        rows = await session.stream(text(sql).execution_options(yield_per=batch), params)
        q = np.asarray(query_vector, dtype=np.float32)
        q_norm = float(np.linalg.norm(q)) or 1.0
        scored: list[tuple[str, float]] = []
        async for part in rows.partitions(batch):
            valid = [row for row in part if len(row.embedding) == dim]
            if valid:
                matrix = np.asarray([r.embedding for r in valid], dtype=np.float32)
                norms = np.linalg.norm(matrix, axis=1) * q_norm
                sims = np.einsum("ij,j->i", matrix, q) / np.where(norms > 0, norms, 1)
                scored.extend((str(r.chunk_id), float(sim)) for r, sim in zip(valid, sims) if sim > 0)
                scored.sort(key=lambda item: (-item[1], item[0]))
                del scored[limit:]
        return scored

    # ------------------------------------------------------------------
    # 状态与重嵌入
    # ------------------------------------------------------------------
    async def health(self, session: AsyncSession | None = None) -> dict[str, Any]:
        """返回向量库状态，优先展示当前生效档案的模型与维度。"""
        model = settings.embedding_model_key
        dim = int(settings.ai_embed_dim)
        if session is not None:
            # 档案表存在时以数据库中的 active 档案为准（支持运行时平滑切换）
            try:
                row = (
                    await session.execute(
                        text(
                            "SELECT model_key, dim FROM embedding_profiles "
                            "WHERE is_active = TRUE LIMIT 1"
                        )
                    )
                ).first()
                if row is not None:
                    model = str(row.model_key)
                    dim = int(row.dim)
            except Exception:
                # 未执行 004 迁移或表暂时不可用时退回环境变量配置
                await session.rollback()
        mode = await self.ensure(session, dim)
        return {
            "backend": self.backend,
            "mode": mode,
            "table": self._tables.get(dim) or f"{self._prefix}_{dim}",
            "model": model,
            "dim": dim,
        }

    async def stale_chunk_count(self, session: AsyncSession) -> int:
        """统计还没有当前生效模型向量的分块数量。"""
        model = settings.embedding_model_key
        try:
            row_active = (
                await session.execute(
                    text(
                        "SELECT model_key FROM embedding_profiles "
                        "WHERE is_active = TRUE LIMIT 1"
                    )
                )
            ).first()
            if row_active is not None:
                model = str(row_active.model_key)
        except Exception:
            await session.rollback()
        row = (
            await session.execute(
                text(
                    """
                    SELECT COUNT(*) AS cnt
                    FROM document_chunks c
                    LEFT JOIN chunk_embeddings e
                      ON e.chunk_id = c.id AND e.model = :model
                    WHERE e.chunk_id IS NULL
                    """
                ),
                {"model": model},
            )
        ).first()
        return int(row.cnt) if row else 0


# 全局单例
vector_store = VectorStore()
