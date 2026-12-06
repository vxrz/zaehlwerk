-- Adds the outcome of each access-log entry: `answered` or the refusal code.
-- Rows written before this migration keep NULL.
ALTER TABLE {{prefix}}access_log ADD COLUMN outcome TEXT;

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0002_zw_access_log_outcome', 'applied', CAST(EXTRACT(EPOCH FROM date_trunc('milliseconds', clock_timestamp())) * 1000 AS BIGINT))
  ON CONFLICT (name) DO NOTHING;
