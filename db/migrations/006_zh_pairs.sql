-- 单独执行，不包在事务中。按连续中文串提取重叠二字词，避免跨标点、换行凑词。
CREATE OR REPLACE FUNCTION myrag_zh_pairs(body text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT COALESCE(array_agg(DISTINCT substr(run[1], i, 2)), ARRAY[]::text[])
    FROM regexp_matches(body COLLATE "C", '[㐀-鿿]{2,}', 'g') AS run
    CROSS JOIN LATERAL generate_series(1, char_length(run[1]) - 1) AS i
$$;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chunks_zh_pairs ON document_chunks USING gin (myrag_zh_pairs(content));
ANALYZE document_chunks;
