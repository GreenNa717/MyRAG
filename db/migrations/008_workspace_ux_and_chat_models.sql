-- =============================================================================
-- 工作台体验升级：对话模型档案 + 历史默认管理员显示名清理
--
-- 说明：
--   * chat_profiles 保存可切换的对话生成模型档案（不触碰向量模型与已有向量）；
--   * 仅修复默认初始管理员遗留的竞赛称呼，不误伤用户自定义昵称；
--   * 不修改任何已有表结构、枚举约束或向量数据；
--   * 幂等脚本，可反复执行。
-- =============================================================================

BEGIN;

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

-- 任意时刻最多一个默认对话模型
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_profiles_default
    ON chat_profiles (is_default) WHERE is_default = TRUE;

UPDATE users
   SET display_name = '管理员'
 WHERE username = 'admin'
   AND display_name = '队长';

COMMIT;
