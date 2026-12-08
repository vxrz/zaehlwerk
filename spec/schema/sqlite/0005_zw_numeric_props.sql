-- Numeric props (decision 0017): the raw values in events.nums, and per
-- day-cell and key their sum, the events that carried the key, the
-- distinct visitors among them, the largest absolute per-visitor sum
-- (top) and the sum of absolute per-visitor sums (abs_total). total, top
-- and abs_total are NULL where abs_total is above 2^53 - 1.
-- Additive: existing rows are unchanged.
ALTER TABLE {{prefix}}events ADD COLUMN nums TEXT;

CREATE TABLE IF NOT EXISTS {{prefix}}rollup_day_num (
  day           TEXT    NOT NULL,
  app           TEXT    NOT NULL,
  grouping      TEXT    NOT NULL DEFAULT '',
  kind          TEXT    NOT NULL DEFAULT '',
  name          TEXT    NOT NULL DEFAULT '',
  props         TEXT    NOT NULL DEFAULT '',
  referrer_host TEXT    NOT NULL DEFAULT '',
  country       TEXT    NOT NULL DEFAULT '',
  device        TEXT    NOT NULL DEFAULT '',
  num_key       TEXT    NOT NULL,
  total         INTEGER,
  events        INTEGER NOT NULL,
  visitors      INTEGER,
  top           INTEGER,
  abs_total     INTEGER,
  PRIMARY KEY (app, day, grouping, kind, name, props, referrer_host, country, device, num_key)
);

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0005_zw_numeric_props', 'applied', CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER))
  ON CONFLICT (name) DO NOTHING;
