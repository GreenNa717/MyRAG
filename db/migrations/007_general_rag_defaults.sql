-- =============================================================================
-- 007_general_rag_defaults.sql
-- 通用 RAG 知识库增量迁移：为数据源增加「入库审核策略」覆写列，
-- 为对话消息增加「问答模式」记录列。
--
-- 说明：
--   * 仅做可空列增量添加，完全幂等，可重复执行；
--   * 不修改、不删除、不重命名任何已有表/列/约束/索引；
--   * 不触碰 chunk_embeddings / chunk_vectors_* 等向量物理表，无需重索引。
-- =============================================================================

-- data_sources.require_review:
--   NULL  → 继承全局默认 INGEST_REQUIRE_REVIEW（默认 false，直通入库）
--   TRUE  → 该数据源上传/扫描后必须人工审核入库
--   FALSE → 该数据源强制直通入库
ALTER TABLE data_sources
    ADD COLUMN IF NOT EXISTS require_review BOOLEAN DEFAULT NULL;

COMMENT ON COLUMN data_sources.require_review IS
    '入库审核策略覆写：NULL 继承全局默认，TRUE 人工审核，FALSE 直通入库';

-- chat_messages.answer_mode:
--   记录单条助手回复使用的问答模式（grounded / strict_quote）；
--   旧消息保持 NULL，读取时按默认模式兼容处理。
ALTER TABLE chat_messages
    ADD COLUMN IF NOT EXISTS answer_mode VARCHAR(24);

COMMENT ON COLUMN chat_messages.answer_mode IS
    '该条回复使用的问答模式：grounded / strict_quote，旧数据为空';
