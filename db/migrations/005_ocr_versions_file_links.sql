-- 第四轮：OCR 配置沿用应用环境变量，报告与源码互指使用轻量关系表。
BEGIN;
-- 首版以自身 id 为链标识，后续版本继承首版 id。中间版本失败或删除不会断链。
ALTER TABLE files ADD COLUMN IF NOT EXISTS version_group UUID;
CREATE INDEX IF NOT EXISTS idx_files_version_group
    ON files ((COALESCE(version_group, id)), version_no DESC) WHERE is_deleted = FALSE;

CREATE TABLE IF NOT EXISTS file_links (
    report_file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    code_file_id   UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    relation_type  VARCHAR(24) NOT NULL DEFAULT 'companion',
    confidence     REAL NOT NULL DEFAULT 0.5,
    reason         TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (report_file_id, code_file_id, relation_type),
    CHECK (report_file_id <> code_file_id),
    CHECK (relation_type IN ('companion','implements','references'))
);
-- 已部署基础关系表的库也可直接升级。每个定位保存片段 id、行页信息和限长摘录。
ALTER TABLE file_links ADD COLUMN IF NOT EXISTS anchors JSONB NOT NULL DEFAULT '[]';
CREATE INDEX IF NOT EXISTS idx_file_links_report ON file_links(report_file_id);
CREATE INDEX IF NOT EXISTS idx_file_links_code ON file_links(code_file_id);
COMMIT;
