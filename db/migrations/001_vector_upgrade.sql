-- =============================================================================
-- 可选升级：把 embedding 从 real[] 原地升级为 pgvector 的 vector(1024) + HNSW 索引
--
-- 前置条件：已安装 pgvector 扩展（Windows 需自行编译或用预编译包）。
-- 执行时机：装好扩展后跑一次即可，业务代码无需改动（检索器自动切换到 pgvector 通道）。
-- 注意：维度必须与 .env 的 AI_EMBED_DIM 一致，否则转换会失败。
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE document_chunks
    ALTER COLUMN embedding TYPE vector(1024) USING embedding::vector;

CREATE INDEX IF NOT EXISTS idx_chunks_embedding
    ON document_chunks USING hnsw (embedding vector_cosine_ops);
