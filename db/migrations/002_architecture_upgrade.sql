-- =============================================================================
-- 架构升级：多数据源 + 大文档页级处理 + 可恢复索引任务 + 向量隔离
--
-- 幂等脚本：可反复执行。适用于从 v0.2 旧库原地升级，也适用于全新库。
-- 升级后原有 web_upload / nas_scan 记录会自动归属到内置数据源。
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. 数据源
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS data_sources (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            VARCHAR(128) NOT NULL,
    kind            VARCHAR(16)  NOT NULL
                    CHECK (kind IN ('upload','local','s3','database')),
    config          JSONB        NOT NULL DEFAULT '{}'::jsonb,
    visibility      VARCHAR(16)  NOT NULL DEFAULT 'public'
                    CHECK (visibility IN ('public','restricted')),
    enabled         BOOLEAN      NOT NULL DEFAULT TRUE,
    builtin         BOOLEAN      NOT NULL DEFAULT FALSE,
    group_strategy  VARCHAR(24)  NOT NULL DEFAULT 'top_dir',
    status          VARCHAR(16)  NOT NULL DEFAULT 'ready',
    last_scan_at    TIMESTAMPTZ,
    last_error      TEXT,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sources_builtin_upload
    ON data_sources (kind) WHERE builtin = TRUE AND kind = 'upload';

CREATE TABLE IF NOT EXISTS data_source_acl (
    source_id       UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    can_scan        BOOLEAN NOT NULL DEFAULT FALSE,
    can_manage      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (source_id, user_id)
);

-- -----------------------------------------------------------------------------
-- 2. 批次与文件扩展
-- -----------------------------------------------------------------------------
ALTER TABLE upload_batches ADD COLUMN IF NOT EXISTS source_id UUID REFERENCES data_sources(id) ON DELETE SET NULL;
ALTER TABLE upload_batches ALTER COLUMN source_type TYPE VARCHAR(24);
ALTER TABLE upload_batches DROP CONSTRAINT IF EXISTS upload_batches_source_type_check;
ALTER TABLE upload_batches DROP CONSTRAINT IF EXISTS ck_batches_source_type;
ALTER TABLE upload_batches ADD CONSTRAINT ck_batches_source_type
    CHECK (source_type IN ('web_upload','nas_scan','local_scan','s3_scan','db_scan'));
CREATE INDEX IF NOT EXISTS idx_batches_source ON upload_batches(source_id);

ALTER TABLE files ADD COLUMN IF NOT EXISTS source_id UUID REFERENCES data_sources(id) ON DELETE SET NULL;
ALTER TABLE files ADD COLUMN IF NOT EXISTS locator JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE files ADD COLUMN IF NOT EXISTS pages_total INT NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN IF NOT EXISTS pages_done INT NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN IF NOT EXISTS chunks_count INT NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN IF NOT EXISTS ocr_needed INT NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN IF NOT EXISTS parse_engine VARCHAR(32);
ALTER TABLE files ALTER COLUMN source_type TYPE VARCHAR(24);
ALTER TABLE files DROP CONSTRAINT IF EXISTS files_source_type_check;
ALTER TABLE files DROP CONSTRAINT IF EXISTS ck_files_source_type;
ALTER TABLE files ADD CONSTRAINT ck_files_source_type
    CHECK (source_type IN ('web_upload','nas_scan','local_scan','s3_scan','db_scan'));
CREATE INDEX IF NOT EXISTS idx_files_source ON files(source_id);

-- -----------------------------------------------------------------------------
-- 3. 解析单元表
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_pages (
    id              BIGSERIAL PRIMARY KEY,
    file_id         UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    unit_no         INT  NOT NULL,
    page_no         INT,
    char_count      INT  NOT NULL DEFAULT 0,
    content_hash    CHAR(64),
    status          VARCHAR(16) NOT NULL DEFAULT 'OK'
                    CHECK (status IN ('OK','EMPTY','OCR_NEEDED','FAILED')),
    error_msg       TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (file_id, unit_no)
);
CREATE INDEX IF NOT EXISTS idx_pages_file ON document_pages (file_id, unit_no);

-- -----------------------------------------------------------------------------
-- 4. 分块扩展与向量隔离表
-- -----------------------------------------------------------------------------
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS page_start INT;
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS page_end INT;
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS section_path TEXT;
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS chunk_level VARCHAR(16) NOT NULL DEFAULT 'page';
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS content_hash CHAR(64);
ALTER TABLE document_chunks ADD COLUMN IF NOT EXISTS char_count INT NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS uq_chunks_file_index ON document_chunks (file_id, chunk_index);

CREATE TABLE IF NOT EXISTS chunk_embeddings (
    chunk_id        UUID NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
    model           VARCHAR(160) NOT NULL,
    dim             INT  NOT NULL,
    embedding       REAL[],
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (chunk_id, model)
);
CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model ON chunk_embeddings (model, dim);

-- 把旧 embedding 搬进新表（模型名标记为 legacy，升级后可重嵌入）
INSERT INTO chunk_embeddings (chunk_id, model, dim, embedding)
SELECT id, 'legacy', COALESCE(array_length(embedding, 1), 0), embedding
FROM document_chunks
WHERE COALESCE(array_length(embedding, 1), 0) > 0
ON CONFLICT DO NOTHING;

-- -----------------------------------------------------------------------------
-- 5. 索引任务队列与工具审计
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS index_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id         UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    project_id      UUID REFERENCES projects(id) ON DELETE CASCADE,
    kind            VARCHAR(16) NOT NULL DEFAULT 'ingest'
                    CHECK (kind IN ('ingest','embed')),
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','running','done','failed','canceled')),
    cursor          JSONB NOT NULL DEFAULT '{}'::jsonb,
    progress        JSONB NOT NULL DEFAULT '{}'::jsonb,
    attempts        INT   NOT NULL DEFAULT 0,
    max_attempts    INT   NOT NULL DEFAULT 3,
    worker_id       VARCHAR(64),
    heartbeat_at    TIMESTAMPTZ,
    error           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at      TIMESTAMPTZ,
    finished_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_jobs_queue ON index_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_file  ON index_jobs (file_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_active
    ON index_jobs (file_id, kind) WHERE status IN ('pending','running');

CREATE TABLE IF NOT EXISTS tool_audit_logs (
    id              BIGSERIAL PRIMARY KEY,
    user_id         UUID REFERENCES users(id) ON DELETE SET NULL,
    tool_name       VARCHAR(64) NOT NULL,
    args            JSONB NOT NULL DEFAULT '{}'::jsonb,
    ok              BOOLEAN NOT NULL DEFAULT TRUE,
    error           TEXT,
    duration_ms     INT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tool_logs_user ON tool_audit_logs (user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 6. 内置数据源与旧数据回填
-- -----------------------------------------------------------------------------
INSERT INTO data_sources (name, kind, config, builtin, visibility)
SELECT '网页投递', 'upload', '{"root":"./.local/uploads"}'::jsonb, TRUE, 'public'
WHERE NOT EXISTS (SELECT 1 FROM data_sources WHERE kind = 'upload' AND builtin = TRUE);

INSERT INTO data_sources (name, kind, config, builtin, visibility)
SELECT '默认本地归档', 'local', '{"root":"./mock_nas"}'::jsonb, FALSE, 'public'
WHERE NOT EXISTS (SELECT 1 FROM data_sources WHERE kind = 'local');

UPDATE files
SET source_id = (SELECT id FROM data_sources WHERE kind = 'upload' ORDER BY builtin DESC, created_at LIMIT 1),
    locator = COALESCE(NULLIF(locator, '{}'::jsonb), jsonb_build_object('path', relative_path))
WHERE source_type = 'web_upload' AND source_id IS NULL;

UPDATE files
SET source_id = (SELECT id FROM data_sources WHERE kind = 'local' ORDER BY created_at LIMIT 1),
    locator = COALESCE(NULLIF(locator, '{}'::jsonb), jsonb_build_object('path', relative_path))
WHERE source_type = 'nas_scan' AND source_id IS NULL;

UPDATE upload_batches
SET source_id = (SELECT id FROM data_sources WHERE kind = 'upload' ORDER BY builtin DESC, created_at LIMIT 1)
WHERE source_type = 'web_upload' AND source_id IS NULL;

UPDATE upload_batches
SET source_id = (SELECT id FROM data_sources WHERE kind = 'local' ORDER BY created_at LIMIT 1)
WHERE source_type = 'nas_scan' AND source_id IS NULL;

COMMIT;
