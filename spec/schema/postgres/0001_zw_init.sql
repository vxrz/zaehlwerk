-- Zaehlwerk schema v1 for PostgreSQL 12 or newer.
-- Replace {{prefix}} with the table prefix (default zw_) before running.
-- Idempotent: running the file again changes nothing. See spec/schema/README.md.

CREATE TABLE IF NOT EXISTS {{prefix}}events (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts            BIGINT NOT NULL,
  app           TEXT    NOT NULL,
  kind          TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  props         TEXT,
  visitor       TEXT,
  referrer_host TEXT,
  country       TEXT,
  device        TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS {{prefix}}events_app_ts
  ON {{prefix}}events (app, ts);

CREATE TABLE IF NOT EXISTS {{prefix}}salt (
  day        TEXT   NOT NULL PRIMARY KEY,
  salt       BYTEA NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS {{prefix}}rollup_hour (
  bucket        BIGINT NOT NULL,
  app           TEXT    NOT NULL,
  kind          TEXT    NOT NULL DEFAULT '',
  name          TEXT    NOT NULL DEFAULT '',
  props         TEXT    NOT NULL DEFAULT '',
  referrer_host TEXT    NOT NULL DEFAULT '',
  country       TEXT    NOT NULL DEFAULT '',
  device        TEXT    NOT NULL DEFAULT '',
  events        BIGINT NOT NULL,
  PRIMARY KEY (app, bucket, kind, name, props, referrer_host, country, device)
);

CREATE TABLE IF NOT EXISTS {{prefix}}rollup_day (
  day           TEXT    NOT NULL,
  app           TEXT    NOT NULL,
  grouping      TEXT    NOT NULL DEFAULT '',
  kind          TEXT    NOT NULL DEFAULT '',
  name          TEXT    NOT NULL DEFAULT '',
  props         TEXT    NOT NULL DEFAULT '',
  referrer_host TEXT    NOT NULL DEFAULT '',
  country       TEXT    NOT NULL DEFAULT '',
  device        TEXT    NOT NULL DEFAULT '',
  events        BIGINT NOT NULL,
  visitors      BIGINT,
  PRIMARY KEY (app, day, grouping, kind, name, props, referrer_host, country, device)
);

CREATE TABLE IF NOT EXISTS {{prefix}}access_log (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       BIGINT NOT NULL,
  app      TEXT    NOT NULL,
  actor    TEXT    NOT NULL,
  action   TEXT    NOT NULL,
  question TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS {{prefix}}access_log_app_at
  ON {{prefix}}access_log (app, at);

CREATE TABLE IF NOT EXISTS {{prefix}}meta (
  name       TEXT    NOT NULL PRIMARY KEY,
  value      TEXT,
  expires_at BIGINT,
  updated_at BIGINT  NOT NULL
);

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0001_zw_init', 'applied', CAST(EXTRACT(EPOCH FROM date_trunc('milliseconds', clock_timestamp())) * 1000 AS BIGINT))
  ON CONFLICT (name) DO NOTHING;
