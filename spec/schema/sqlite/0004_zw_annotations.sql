-- Adds annotations: short operator notes on a day (a release, an outage)
-- that the dashboard marks on its charts. The text is typed by the host and
-- never filled from events or visitors. Existing tables are not touched.
CREATE TABLE IF NOT EXISTS {{prefix}}annotations (
  id         INTEGER PRIMARY KEY,
  app        TEXT    NOT NULL,
  day        TEXT    NOT NULL,
  text       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS {{prefix}}annotations_app_day
  ON {{prefix}}annotations (app, day);

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0004_zw_annotations', 'applied', CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER))
  ON CONFLICT (name) DO NOTHING;
