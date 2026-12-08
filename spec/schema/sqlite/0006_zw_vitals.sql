-- Web Vitals per route as daily histograms (decision 0018).
-- `bucket` is the upper bound of the bucket; `samples` the number of
-- samples in it. Values: ms for lcp and inp, thousandths for cls.
CREATE TABLE IF NOT EXISTS {{prefix}}vitals (
  app     TEXT    NOT NULL,
  day     TEXT    NOT NULL,
  route   TEXT    NOT NULL,
  metric  TEXT    NOT NULL,
  bucket  INTEGER NOT NULL,
  samples INTEGER NOT NULL,
  PRIMARY KEY (app, day, route, metric, bucket)
);

-- Distinct visitors who sent a sample per cell, for the k check.
CREATE TABLE IF NOT EXISTS {{prefix}}vitals_visitors (
  app      TEXT    NOT NULL,
  day      TEXT    NOT NULL,
  route    TEXT    NOT NULL,
  metric   TEXT    NOT NULL,
  visitors INTEGER NOT NULL,
  PRIMARY KEY (app, day, route, metric)
);

-- Visitor hashes that already sent a sample per cell. Deleted with the
-- day's salt at day close.
CREATE TABLE IF NOT EXISTS {{prefix}}vitals_seen (
  day     TEXT NOT NULL,
  app     TEXT NOT NULL,
  route   TEXT NOT NULL,
  metric  TEXT NOT NULL,
  visitor TEXT NOT NULL,
  PRIMARY KEY (day, app, route, metric, visitor)
);

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0006_zw_vitals', 'applied', CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER))
  ON CONFLICT (name) DO NOTHING;
