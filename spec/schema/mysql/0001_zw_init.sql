-- Zaehlwerk schema v1 for MySQL 8.0.17 or newer and MariaDB 10.6 or newer.
-- Replace {{prefix}} with the table prefix (default zw_) and {{collation}}
-- with a binary NO PAD collation of utf8mb4 (utf8mb4_0900_bin on MySQL,
-- utf8mb4_nopad_bin on MariaDB) before running.
-- Idempotent: running the file again changes nothing. See spec/schema/README.md.

CREATE TABLE IF NOT EXISTS {{prefix}}events (
  id            BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ts            BIGINT NOT NULL,
  app           VARCHAR(64) NOT NULL,
  kind          TEXT NOT NULL,
  name          MEDIUMTEXT NOT NULL,
  props         MEDIUMTEXT,
  visitor       TEXT,
  referrer_host TEXT,
  country       TEXT,
  device        TEXT NOT NULL,
  INDEX {{prefix}}events_app_ts (app, ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={{collation}};

CREATE TABLE IF NOT EXISTS {{prefix}}salt (
  day        VARCHAR(10) NOT NULL PRIMARY KEY,
  salt       VARBINARY(32) NOT NULL,
  created_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={{collation}};

-- The dimensions are unbounded TEXT, so uniqueness is kept by a SHA-256
-- of their exact bytes (each value prefixed with its length) instead of a
-- primary key over the columns themselves. A TEXT default must be an
-- expression in parentheses (MySQL 8.0.13+).
CREATE TABLE IF NOT EXISTS {{prefix}}rollup_hour (
  id            BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  bucket        BIGINT NOT NULL,
  app           VARCHAR(64) NOT NULL,
  kind          TEXT NOT NULL DEFAULT (''),
  name          MEDIUMTEXT NOT NULL DEFAULT (''),
  props         MEDIUMTEXT NOT NULL DEFAULT (''),
  referrer_host TEXT NOT NULL DEFAULT (''),
  country       TEXT NOT NULL DEFAULT (''),
  device        TEXT NOT NULL DEFAULT (''),
  events        BIGINT NOT NULL,
  dims_key      BINARY(32) AS (UNHEX(SHA2(CONCAT(
    LENGTH(kind), ':', kind, LENGTH(name), ':', name,
    LENGTH(props), ':', props, LENGTH(referrer_host), ':', referrer_host,
    LENGTH(country), ':', country, LENGTH(device), ':', device), 256))) STORED,
  UNIQUE KEY {{prefix}}rollup_hour_key (app, bucket, dims_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={{collation}};

CREATE TABLE IF NOT EXISTS {{prefix}}rollup_day (
  id            BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  day           VARCHAR(10) NOT NULL,
  app           VARCHAR(64) NOT NULL,
  `grouping`    TEXT NOT NULL DEFAULT (''),
  kind          TEXT NOT NULL DEFAULT (''),
  name          MEDIUMTEXT NOT NULL DEFAULT (''),
  props         MEDIUMTEXT NOT NULL DEFAULT (''),
  referrer_host TEXT NOT NULL DEFAULT (''),
  country       TEXT NOT NULL DEFAULT (''),
  device        TEXT NOT NULL DEFAULT (''),
  events        BIGINT NOT NULL,
  visitors      BIGINT,
  dims_key      BINARY(32) AS (UNHEX(SHA2(CONCAT(
    LENGTH(`grouping`), ':', `grouping`, LENGTH(kind), ':', kind,
    LENGTH(name), ':', name, LENGTH(props), ':', props,
    LENGTH(referrer_host), ':', referrer_host, LENGTH(country), ':', country,
    LENGTH(device), ':', device), 256))) STORED,
  UNIQUE KEY {{prefix}}rollup_day_key (app, day, dims_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={{collation}};

CREATE TABLE IF NOT EXISTS {{prefix}}access_log (
  id       BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  at       BIGINT NOT NULL,
  app      VARCHAR(64) NOT NULL,
  actor    TEXT NOT NULL,
  action   TEXT NOT NULL,
  question MEDIUMTEXT NOT NULL,
  INDEX {{prefix}}access_log_app_at (app, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={{collation}};

CREATE TABLE IF NOT EXISTS {{prefix}}meta (
  name       VARCHAR(255) NOT NULL PRIMARY KEY,
  value      TEXT,
  expires_at BIGINT,
  updated_at BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE={{collation}};

-- The stamp is integer ms UTC, whatever the session time zone.
INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0001_zw_init', 'applied', TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', UTC_TIMESTAMP(3)) DIV 1000)
  ON DUPLICATE KEY UPDATE name = name;
