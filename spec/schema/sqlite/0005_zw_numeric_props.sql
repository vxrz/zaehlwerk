-- Numeric props (decision 0017): the raw values in events.nums, and per
-- day-cell and key their sum, the events that carried the key and the
-- distinct visitors among them. Additive; existing rows are unchanged.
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
  total         INTEGER NOT NULL,
  events        INTEGER NOT NULL,
  visitors      INTEGER,
  PRIMARY KEY (app, day, grouping, kind, name, props, referrer_host, country, device, num_key)
);

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0005_zw_numeric_props', 'applied', CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER))
  ON CONFLICT (name) DO NOTHING;
