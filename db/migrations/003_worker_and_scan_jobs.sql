-- =============================================================================
-- 扫描任务后台化：scan_jobs 表 + 队列索引
--
-- 幂等脚本，可反复执行。对应架构优化第三阶段：
-- 数据源扫描不再同步阻塞 HTTP 请求，由 worker 逐分组处理并写进度；
-- 同一数据源同时只允许一个活跃扫描任务，重复点击扫描会复用现有任务。
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS scan_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id       UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    status          VARCHAR(16) NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','running','done','failed','canceled')),
    progress        JSONB NOT NULL DEFAULT '{}'::jsonb,
    result          JSONB NOT NULL DEFAULT '{}'::jsonb,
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

COMMIT;
