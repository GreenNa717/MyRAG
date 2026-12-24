-- 009_user_preferences.sql
-- 每个用户独立的界面与工作台偏好（主题、调色盘、阅读排版、对话默认值等）。
-- 幂等增量迁移：仅新增表，不改动现有表结构、数据源、文件与向量。

BEGIN;

CREATE TABLE IF NOT EXISTS user_preferences (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    preferences  JSONB        NOT NULL DEFAULT '{}'::jsonb,
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMIT;
