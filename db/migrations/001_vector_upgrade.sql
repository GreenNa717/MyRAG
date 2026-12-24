-- =============================================================================
-- 可选升级：启用 pgvector。保留 document_chunks.embedding 旧数组兼容列。
--
-- 前置条件：已安装 pgvector 扩展（Windows 需自行编译或用预编译包）。
-- 现有旧库还需应用 002 至最新迁移。以 VECTOR_BACKEND=pg 重启服务，
-- VectorStore.ensure 按维度建表，按 (chunk_id, model) 回填 chunk_embeddings 数组并建立 HNSW。
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector;
