-- =============================================================================
-- 竞赛团队 NAS 智能档案馆 —— 全量建表脚本
-- 目标库：PostgreSQL 16 / 17 / 18
--
-- 设计要点：
--   1. 一份库同时承担 业务元数据 + 全文/模糊检索 + 向量检索（pgvector 可选）。
--   2. embedding 列故意用 real[] 而非 vector(1024)：本机未装 pgvector 时也能建库，
--      装好 pgvector 后执行 db/migrations/001_vector_upgrade.sql 原地升级，无需重建。
--   3. 中文检索走 pg_trgm 三元组相似度，不依赖 zhparser；拉丁标识符同时走 tsvector。
--   4. 全库无物理删除：删除一律置 is_deleted，保护 NAS 原始资料可追溯。
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- -----------------------------------------------------------------------------
-- 1. 用户表
--    毕业离队不删行，只把 status 改为 graduated：禁止登录但保留作者署名。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username        VARCHAR(64)  NOT NULL UNIQUE,          -- 登录名
    password_hash   TEXT         NOT NULL,                 -- bcrypt 哈希
    display_name    VARCHAR(64)  NOT NULL,                 -- 展示名，如「24届张三」
    role            VARCHAR(16)  NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
    status          VARCHAR(16)  NOT NULL DEFAULT 'active' CHECK (status IN ('active','graduated')),
    cohort_year     INT,                                   -- 届别，如 2024
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 2. 比赛项目表（档案馆卡片）
--    source 记录卡片来源：AI 自动建议生成 or 管理员手工建立。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            VARCHAR(255) NOT NULL,
    competition     VARCHAR(128),
    year            INT,
    track           VARCHAR(64),
    summary         TEXT,                                  -- AI 生成的项目摘要
    tags            JSONB        NOT NULL DEFAULT '[]'::jsonb,
    status          VARCHAR(24)  NOT NULL DEFAULT 'pending_review'
                    CHECK (status IN ('pending_review','draft','archived')),
    source          VARCHAR(16)  NOT NULL DEFAULT 'ai_generated'
                    CHECK (source IN ('ai_generated','manual')),
    owner_id        UUID REFERENCES users(id) ON DELETE SET NULL,
    locked_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    locked_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
CREATE INDEX IF NOT EXISTS idx_projects_year   ON projects(year);
CREATE INDEX IF NOT EXISTS idx_projects_tags   ON projects USING gin (tags);

-- -----------------------------------------------------------------------------
-- 3. 项目成员表
--    支撑「队员只能修改自己参与的 draft 项目」这条权限规则。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project_members (
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
    member_role     VARCHAR(16) NOT NULL DEFAULT 'contributor'
                    CHECK (member_role IN ('owner','contributor')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (project_id, user_id)
);

-- -----------------------------------------------------------------------------
-- 4. 投放批次表
--    审核的原子单位。一次网页投递或一次 NAS 目录扫描 = 一条批次，
--    批次下挂若干文件，管理员对批次整体批准（可勾选子集）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS upload_batches (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submitted_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    user_note       TEXT,                                  -- 队员投递时的大白话附言
    source_type     VARCHAR(16) NOT NULL DEFAULT 'web_upload'
                    CHECK (source_type IN ('web_upload','nas_scan')),
    origin_path     TEXT,                                  -- NAS 扫描批次记录来源目录
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','scanning','reviewing','approved','rejected')),
    file_count      INT NOT NULL DEFAULT 0,                -- 批次内有效文件数（冗余统计）
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_batches_status ON upload_batches(status, created_at DESC);

-- -----------------------------------------------------------------------------
-- 5. 文件资产表
--    content_metrics 存「页数 / 函数数 / 行数 / 子文件数」等度量，
--    用于版本比对时判断哪份更新、哪份更全（不做文本 diff）。
--    origin_archive 记录该文件解压自哪个压缩包，保证来源可追溯。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS files (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id        UUID REFERENCES upload_batches(id) ON DELETE SET NULL,
    project_id      UUID REFERENCES projects(id)       ON DELETE SET NULL,
    source_type     VARCHAR(16) NOT NULL DEFAULT 'web_upload'
                    CHECK (source_type IN ('web_upload','nas_scan')),
    relative_path   TEXT         NOT NULL,                 -- NAS 相对路径或上传相对路径
    file_name       VARCHAR(255) NOT NULL,
    file_ext        VARCHAR(16)  NOT NULL,                 -- 小写，含点，如 .py
    doc_type        VARCHAR(16)  NOT NULL DEFAULT 'other'
                    CHECK (doc_type IN ('code','report','rule','ppt','other')),
    language        VARCHAR(32),                           -- python / cpp / typescript ...
    sha256_hash     CHAR(64)     NOT NULL,
    file_size       BIGINT       NOT NULL,
    mtime           TIMESTAMPTZ,
    version_no      INT          NOT NULL DEFAULT 1,
    parent_file_id  UUID REFERENCES files(id) ON DELETE SET NULL,
    uploaded_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    index_status    VARCHAR(16)  NOT NULL DEFAULT 'PENDING'
                    CHECK (index_status IN ('PENDING','PARSING','EMBEDDING','READY','FAILED','SKIPPED')),
    error_msg       TEXT,
    content_metrics JSONB        NOT NULL DEFAULT '{}'::jsonb,
    origin_archive  TEXT,
    is_deleted      BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_files_sha256  ON files(sha256_hash);
CREATE INDEX IF NOT EXISTS idx_files_batch   ON files(batch_id);
CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_files_status  ON files(index_status) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_files_name_trgm ON files USING gin (file_name gin_trgm_ops);

-- -----------------------------------------------------------------------------
-- 6. 智能入库审核单表
--    ai_suggestion 结构示例（JSONB，可随版本扩展而不用改表）：
--    {
--      "project_proposal": {"name":"2025国赛A题_智慧调度","year":2025,"track":"A题","tags":["Dijkstra"]},
--      "duplicate_files":  [{"file_id":"...","reason":"sha256"}],
--      "similar_versions": [{"file_id":"...","score":0.86,"newer":"self","completeness":"self"}],
--      "pairing_suggestions": [{"project_id":"...","score":0.78}]
--    }
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_tasks (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id          UUID NOT NULL REFERENCES upload_batches(id) ON DELETE CASCADE,
    submitted_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    user_note         TEXT,
    ai_suggestion     JSONB NOT NULL DEFAULT '{}'::jsonb,
    status            VARCHAR(16) NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','approved','rejected')),
    approved_file_ids UUID[],                              -- 实际被批准的文件子集
    created_project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
    reviewed_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON review_tasks(status, created_at DESC);

-- -----------------------------------------------------------------------------
-- 7. 分块与向量表（检索核心表）
--    tsv 生成列负责拉丁标识符与英文词，content 的 trgm 索引负责中文子串。
--    embedding 为 real[]，装了 pgvector 后可原地升级为 vector(1024) + HNSW。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_chunks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_id         UUID NOT NULL REFERENCES files(id)    ON DELETE CASCADE,
    chunk_index     INT  NOT NULL,
    doc_type        VARCHAR(16) NOT NULL,                  -- code | report | rule | summary
    language        VARCHAR(32),
    symbol_name     VARCHAR(255),                          -- 函数/类名，或文档章节标题
    start_line      INT,
    end_line        INT,
    page_num        INT,
    content         TEXT   NOT NULL,                       -- 已含上下文头信息的完整分块文本
    embedding       REAL[] NOT NULL DEFAULT '{}',
    tsv             tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(content, ''))) STORED,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chunks_tsv        ON document_chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS idx_chunks_content_trgm ON document_chunks USING gin (content gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_chunks_filter     ON document_chunks (project_id, doc_type);
CREATE INDEX IF NOT EXISTS idx_chunks_file       ON document_chunks (file_id);

-- -----------------------------------------------------------------------------
-- 8. 对话会话与消息表
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title           VARCHAR(255),
    mode            VARCHAR(24) NOT NULL DEFAULT 'qa'
                    CHECK (mode IN ('qa','compare','strategy')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON chat_sessions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id        UUID NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    role              VARCHAR(16) NOT NULL CHECK (role IN ('user','assistant')),
    content           TEXT NOT NULL,
    rewritten_query   TEXT,
    citations         JSONB NOT NULL DEFAULT '[]'::jsonb,
    latency_ms        INT,
    prompt_tokens     INT,
    completion_tokens INT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON chat_messages(session_id, created_at);
