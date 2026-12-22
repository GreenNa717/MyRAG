-- =============================================================================
-- 向量模型档案与平滑切换
--
-- 目标：换 embedding 模型不再需要停服等待或手动全量重嵌。
--   * embedding_profiles 记录每个模型的连接配置与状态（active / building / failed）；
--   * 旧模型向量继续保留在 chunk_embeddings，切回曾用模型可直接复用；
--   * 切换新模型时后台只补缺失分块，构建完成后由 worker 自动原子切换 active；
--   * system_settings 记录环境变量上次同步的模型，避免重启时把接口切换结果覆盖回去；
--   * index_jobs 增加目标模型字段，使重嵌入任务明确指向某个档案，并放宽唯一索引
--     以允许同一文件同时存在针对不同目标模型的任务。
--
-- 幂等脚本，可反复执行。
-- =============================================================================

BEGIN;

-- 1) 向量模型档案
CREATE TABLE IF NOT EXISTS embedding_profiles (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          VARCHAR(100) NOT NULL,
    provider      VARCHAR(32)  NOT NULL DEFAULT 'mock',
    base_url      VARCHAR(500) NOT NULL DEFAULT '',
    api_key       TEXT         NOT NULL DEFAULT '',      -- 加密后的密钥
    model         VARCHAR(160) NOT NULL DEFAULT '',
    dim           INT          NOT NULL DEFAULT 1024,
    model_key     VARCHAR(240) NOT NULL UNIQUE,          -- provider:model:dim
    is_active     BOOLEAN      NOT NULL DEFAULT FALSE,
    status        VARCHAR(16)  NOT NULL DEFAULT 'ready'
                  CHECK (status IN ('ready','building','failed')),
    last_error    TEXT,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    activated_at  TIMESTAMPTZ
);

-- 任意时刻只允许一个生效模型
CREATE UNIQUE INDEX IF NOT EXISTS uq_embedding_profiles_active
    ON embedding_profiles (is_active) WHERE is_active = TRUE;

-- 2) 简单键值设置表（目前存环境变量同步标记）
CREATE TABLE IF NOT EXISTS system_settings (
    key        VARCHAR(100) PRIMARY KEY,
    value      JSONB        NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 3) 索引任务记录目标向量模型，便于重嵌入任务精准指定模型与维度
ALTER TABLE index_jobs ADD COLUMN IF NOT EXISTS target_model VARCHAR(240);
ALTER TABLE index_jobs ADD COLUMN IF NOT EXISTS target_dim   INT;

-- 同一文件同一类型允许并存的活跃任务按目标模型区分；
-- 旧索引不区分目标模型，切换模型期间会互相阻塞，因此重建。
DROP INDEX IF EXISTS idx_jobs_active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_active
    ON index_jobs (file_id, kind, COALESCE(target_model, ''))
    WHERE status IN ('pending','running');

COMMIT;
