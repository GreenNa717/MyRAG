-- =============================================================================
-- 通用 RAG 知识库 —— 全量建表脚本
-- 目标库：PostgreSQL 16 / 17 / 18
--
-- 设计要点：
--   1. 一份库同时承担 业务元数据 + 全文/模糊检索 + 向量检索（pgvector 可选）。
--   2. chunk_embeddings 标记模型及维度，pgvector 可用时按维度创建独立物理表并回填历史数组。
--   3. 中文长词走 pg_trgm，二字词走重叠词组 GIN 索引，拉丁标识符同时走 tsvector。
--   4. 全库无物理删除：删除一律置 is_deleted，保护 NAS 原始资料可追溯。
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- -----------------------------------------------------------------------------
-- 1. 用户表
--    账号停用归档不删行，只把 status 改为 graduated（停用归档）：禁止登录但保留作者署名。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username        VARCHAR(64)  NOT NULL UNIQUE,          -- 登录名
    password_hash   TEXT         NOT NULL,                 -- bcrypt 哈希
    display_name    VARCHAR(64)  NOT NULL,                 -- 展示名，如「24届张三」
    role            VARCHAR(16)  NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
    status          VARCHAR(16)  NOT NULL DEFAULT 'active' CHECK (status IN ('active','graduated')),
    cohort_year     INT,                                   -- 分组/批次备注年份（可选），如 2024
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 1b. 用户个性化偏好（主题 / 调色盘 / 阅读排版 / 对话默认值）
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_preferences (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    preferences  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- -----------------------------------------------------------------------------
-- 2. 知识集合表（projects 兼容既有表名）
--    source 记录集合来源：AI 自动建议生成 or 管理员手工建立。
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
--    支撑「成员只能修改自己参与的 draft 集合」这条权限规则。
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
--    审核的原子单位。一次本地上传或一次目录扫描 = 一条批次，
--    批次下挂若干文件，管理员对批次整体批准（可勾选子集）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS upload_batches (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submitted_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    user_note       TEXT,                                  -- 提交人上传时的备注
    source_type     VARCHAR(24) NOT NULL DEFAULT 'web_upload'
                    CONSTRAINT ck_batches_source_type
                    CHECK (source_type IN ('web_upload','nas_scan','local_scan','s3_scan','db_scan')),
    source_id       UUID,                                  -- 来源数据源，迁移脚本中补外键
    origin_path     TEXT,                                  -- 扫描批次记录来源目录/前缀/分组
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','scanning','reviewing','approved','rejected')),
    file_count      INT NOT NULL DEFAULT 0,                -- 批次内有效文件数（冗余统计）
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_batches_status ON upload_batches(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_batches_source ON upload_batches(source_id);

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
    source_type     VARCHAR(24) NOT NULL DEFAULT 'web_upload'
                    CONSTRAINT ck_files_source_type
                    CHECK (source_type IN ('web_upload','nas_scan','local_scan','s3_scan','db_scan')),
    source_id       UUID,                                  -- 来源数据源，迁移脚本中补外键
    locator         JSONB        NOT NULL DEFAULT '{}'::jsonb, -- 文件在数据源内的定位（路径/key/主键）
    relative_path   TEXT         NOT NULL,                 -- 展示用相对路径
    file_name       VARCHAR(255) NOT NULL,
    file_ext        VARCHAR(16)  NOT NULL,                 -- 小写，含点，如 .py
    doc_type        VARCHAR(16)  NOT NULL DEFAULT 'other'
                    CHECK (doc_type IN ('code','report','rule','ppt','other')),
    language        VARCHAR(32),                           -- python / cpp / typescript ...
    sha256_hash     CHAR(64)     NOT NULL,
    file_size       BIGINT       NOT NULL,
    mtime           TIMESTAMPTZ,
    version_no      INT          NOT NULL DEFAULT 1,
    version_group   UUID,                                  -- 首版留空，其余版本继承首版 id
    parent_file_id  UUID REFERENCES files(id) ON DELETE SET NULL,
    uploaded_by     UUID REFERENCES users(id) ON DELETE SET NULL,
    index_status    VARCHAR(16)  NOT NULL DEFAULT 'PENDING'
                    CHECK (index_status IN ('PENDING','PARSING','EMBEDDING','READY','FAILED','SKIPPED')),
    error_msg       TEXT,
    content_metrics JSONB        NOT NULL DEFAULT '{}'::jsonb,
    origin_archive  TEXT,
    -- 大文档处理进度：页/单元总数与已完成数，前端据此展示进度
    pages_total     INT          NOT NULL DEFAULT 0,
    pages_done      INT          NOT NULL DEFAULT 0,
    chunks_count    INT          NOT NULL DEFAULT 0,
    ocr_needed      INT          NOT NULL DEFAULT 0,
    parse_engine    VARCHAR(32),
    is_deleted      BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_files_sha256  ON files(sha256_hash);
CREATE INDEX IF NOT EXISTS idx_files_batch   ON files(batch_id);
CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_files_status  ON files(index_status) WHERE is_deleted = FALSE;
CREATE INDEX IF NOT EXISTS idx_files_source  ON files(source_id);
CREATE INDEX IF NOT EXISTS idx_files_name_trgm ON files USING gin (file_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_files_version_group
    ON files ((COALESCE(version_group, id)), version_no DESC) WHERE is_deleted = FALSE;

-- 报告与源码互指。方向固定为报告 -> 源码，关系可由审核后自动推断。
CREATE TABLE IF NOT EXISTS file_links (
    report_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    code_file_id   UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    relation_type  VARCHAR(24) NOT NULL DEFAULT 'companion',
    confidence     REAL NOT NULL DEFAULT 0.5,
    reason         TEXT,
    anchors        JSONB NOT NULL DEFAULT '[]',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (report_file_id, code_file_id, relation_type),
    CHECK (report_file_id <> code_file_id),
    CHECK (relation_type IN ('companion','implements','references'))
);
CREATE INDEX IF NOT EXISTS idx_file_links_report ON file_links(report_file_id);
CREATE INDEX IF NOT EXISTS idx_file_links_code ON file_links(code_file_id);

-- -----------------------------------------------------------------------------
-- 6. 智能入库审核单表
--    ai_suggestion 结构示例（JSONB，可随版本扩展而不用改表）：
--    {
--      "project_proposal": {"name":"示例集合_智慧调度","year":2025,"track":"专题A","tags":["Dijkstra"]},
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
--    embedding 是旧版兼容字段，当前物理向量由 VectorStore 按模型和维度维护。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_chunks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_id         UUID NOT NULL REFERENCES files(id)    ON DELETE CASCADE,
    chunk_index     INT  NOT NULL,                         -- 文件内顺序号，断点续跑按它定位
    doc_type        VARCHAR(16) NOT NULL,                  -- code | report | rule | summary
    language        VARCHAR(32),
    symbol_name     VARCHAR(255),                          -- 函数/类名，或文档章节标题
    start_line      INT,
    end_line        INT,
    page_num        INT,                                   -- 兼容旧字段，等于 page_start
    page_start      INT,                                   -- 起始页/幻灯片序号
    page_end        INT,                                   -- 结束页/幻灯片序号
    section_path    TEXT,                                  -- 章节路径，如「第三章 > 3.2 模型」
    chunk_level     VARCHAR(16) NOT NULL DEFAULT 'page',   -- page | slide | section | text | function
    content_hash    CHAR(64),
    char_count      INT  NOT NULL DEFAULT 0,
    content         TEXT   NOT NULL,                       -- 已含上下文头信息的完整分块文本
    embedding       REAL[] NOT NULL DEFAULT '{}',          -- 兼容旧列；新数据写入 chunk_embeddings
    tsv             tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(content, ''))) STORED,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chunks_tsv        ON document_chunks USING gin (tsv);
CREATE INDEX IF NOT EXISTS idx_chunks_content_trgm ON document_chunks USING gin (content gin_trgm_ops);
CREATE OR REPLACE FUNCTION myrag_zh_pairs(body text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT COALESCE(array_agg(DISTINCT substr(run[1], i, 2)), ARRAY[]::text[])
    FROM regexp_matches(body COLLATE "C", '[㐀-鿿]{2,}', 'g') AS run
    CROSS JOIN LATERAL generate_series(1, char_length(run[1]) - 1) AS i
$$;
CREATE INDEX IF NOT EXISTS idx_chunks_zh_pairs ON document_chunks USING gin (myrag_zh_pairs(content));
CREATE INDEX IF NOT EXISTS idx_chunks_filter     ON document_chunks (project_id, doc_type);
CREATE INDEX IF NOT EXISTS idx_chunks_file       ON document_chunks (file_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chunks_file_index ON document_chunks (file_id, chunk_index);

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
    answer_mode       VARCHAR(24),                         -- 该条回复的问答模式：grounded / strict_quote
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON chat_messages(session_id, created_at);

-- -----------------------------------------------------------------------------
-- 9. 数据源表（本地目录 / 本地上传 / S3 / 外部数据库）
--    config 里的敏感字段（密码、密钥）由应用层加密后存储。
--    visibility=public 时全员可读；restricted 时仅 ACL 中的用户与管理员可读。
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
    require_review  BOOLEAN      DEFAULT NULL,             -- 入库审核策略覆写：NULL 继承全局，TRUE 人工审核，FALSE 直通
    status          VARCHAR(16)  NOT NULL DEFAULT 'ready',
    last_scan_at    TIMESTAMPTZ,
    last_error      TEXT,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sources_builtin_upload
    ON data_sources (kind) WHERE builtin = TRUE AND kind = 'upload';

-- 受限数据源的访问控制表
CREATE TABLE IF NOT EXISTS data_source_acl (
    source_id       UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    can_scan        BOOLEAN NOT NULL DEFAULT FALSE,
    can_manage      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (source_id, user_id)
);

-- -----------------------------------------------------------------------------
-- 10. 文档页/解析单元表
--     支撑几十万页文档的断点续跑与增量重索引：
--     * 每个解析单元一行，记录哈希与状态；
--     * 重跑时哈希未变且分块齐全的单元可以直接跳过；
--     * 扫描件空页标记 OCR_NEEDED，不阻塞其余页。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_pages (
    id              BIGSERIAL PRIMARY KEY,
    file_id         UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    unit_no         INT  NOT NULL,                        -- 顺序解析单元号，从 1 开始
    page_no         INT,                                  -- PDF/PPT 的真实页码，其它类型为 NULL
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
-- 11. 分块向量表（按模型隔离）
--     embedding 列只在无 pgvector 的回退模式下填充；
--     装了 pgvector 时向量写入动态表 chunk_vectors_<dim>，避免重复存储。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chunk_embeddings (
    chunk_id        UUID NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
    model           VARCHAR(160) NOT NULL,                -- provider:model:dim
    dim             INT  NOT NULL,
    embedding       REAL[],                               -- 回退模式使用
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (chunk_id, model)
);
CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model ON chunk_embeddings (model, dim);

-- -----------------------------------------------------------------------------
-- 12. 索引任务队列
--     数据库持久化任务 + 心跳 + 游标，进程重启后可从断点继续；
--     多 worker 通过 FOR UPDATE SKIP LOCKED 抢占，不重复处理。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS index_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id         UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    project_id      UUID REFERENCES projects(id) ON DELETE CASCADE,
    kind            VARCHAR(16) NOT NULL DEFAULT 'ingest'
                    CHECK (kind IN ('ingest','embed')),
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','running','done','failed','canceled')),
    cursor          JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 断点：unit_index / chunk_index 等
    progress        JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 进度：units_total / chunks_done 等
    attempts        INT   NOT NULL DEFAULT 0,
    max_attempts    INT   NOT NULL DEFAULT 3,
    target_model    VARCHAR(240),                        -- 重嵌入任务的目标模型（provider:model:dim）
    target_dim      INT,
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
    ON index_jobs (file_id, kind, COALESCE(target_model, '')) WHERE status IN ('pending','running');

-- -----------------------------------------------------------------------------
-- 13. 工具调用审计日志
-- -----------------------------------------------------------------------------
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
-- 14. 数据源扫描任务队列
--     大目录扫描改为后台执行：HTTP 入队即返回，worker 逐分组扫描并写进度；
--     同一数据源同时只允许一个活跃扫描任务（部分唯一索引保证幂等）。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS scan_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id       UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','running','done','failed','canceled')),
    progress        JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 已处理分组数/已扫文件数
    result          JSONB NOT NULL DEFAULT '{}'::jsonb,   -- 生成的待审批次摘要
    attempts        INT   NOT NULL DEFAULT 0,
    max_attempts    INT   NOT NULL DEFAULT 2,
    worker_id       VARCHAR(64),
    heartbeat_at    TIMESTAMPTZ,
    error           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at      TIMESTAMPTZ,
    finished_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_scan_jobs_queue  ON scan_jobs (status, updated_at);
CREATE INDEX IF NOT EXISTS idx_scan_jobs_source ON scan_jobs (source_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_scan_jobs_active
    ON scan_jobs (source_id) WHERE status IN ('pending','running');

-- -----------------------------------------------------------------------------
-- 15. 向量模型档案与平滑切换
--     每个模型保留自己的向量，切回曾用模型可直接复用；
--     切换新模型时后台补齐缺失分块，完成后自动原子切换 active。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS embedding_profiles (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          VARCHAR(100) NOT NULL,
    provider      VARCHAR(32)  NOT NULL DEFAULT 'mock',
    base_url      VARCHAR(500) NOT NULL DEFAULT '',
    api_key       TEXT         NOT NULL DEFAULT '',      -- 加密后的密钥
    model         VARCHAR(160) NOT NULL DEFAULT '',
    dim           INT          NOT NULL DEFAULT 1024,
    model_key     VARCHAR(240) NOT NULL UNIQUE,
    is_active     BOOLEAN      NOT NULL DEFAULT FALSE,
    status        VARCHAR(16)  NOT NULL DEFAULT 'ready'
                  CHECK (status IN ('ready','building','failed')),
    last_error    TEXT,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    activated_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_embedding_profiles_active
    ON embedding_profiles (is_active) WHERE is_active = TRUE;

-- -----------------------------------------------------------------------------
-- 16. 对话模型档案
--     仅管理问答生成模型（mock / OpenAI 兼容 / Ollama），不影响向量模型与已有向量。
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_profiles (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name             VARCHAR(100) NOT NULL,
    provider         VARCHAR(32)  NOT NULL DEFAULT 'mock',
    base_url         VARCHAR(500) NOT NULL DEFAULT '',
    api_key          TEXT         NOT NULL DEFAULT '',      -- 加密后的密钥
    model            VARCHAR(160) NOT NULL DEFAULT '',
    temperature      DOUBLE PRECISION NOT NULL DEFAULT 0.2,
    max_tokens       INT          NOT NULL DEFAULT 2048,
    reasoning_effort VARCHAR(16)  NOT NULL DEFAULT '',
    is_default       BOOLEAN      NOT NULL DEFAULT FALSE,
    enabled          BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_profiles_default
    ON chat_profiles (is_default) WHERE is_default = TRUE;

CREATE TABLE IF NOT EXISTS system_settings (
    key        VARCHAR(100) PRIMARY KEY,
    value      JSONB        NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
