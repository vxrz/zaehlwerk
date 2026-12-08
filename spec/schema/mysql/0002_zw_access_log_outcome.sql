-- Adds the outcome of each access-log entry: `answered` or the refusal code.
-- Rows written before this migration keep NULL.
-- MySQL commits DDL at once, so a crash can leave the column without the
-- marker below. The migrator then takes the existing column (error 1060)
-- as this statement already applied.
ALTER TABLE {{prefix}}access_log ADD COLUMN outcome TEXT;

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0002_zw_access_log_outcome', 'applied', TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', UTC_TIMESTAMP(3)) DIV 1000)
  ON DUPLICATE KEY UPDATE name = name;
