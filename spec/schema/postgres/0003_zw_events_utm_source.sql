-- Adds the campaign source of a view (decision 0014): the normalised
-- utm_source, only where the host turned it on. Rows written before keep NULL.
-- Rollups keep it in props as the key $utm_source, so their keys are unchanged.
ALTER TABLE {{prefix}}events ADD COLUMN utm_source TEXT;

INSERT INTO {{prefix}}meta (name, value, updated_at)
  VALUES ('migration/0003_zw_events_utm_source', 'applied', CAST(EXTRACT(EPOCH FROM date_trunc('milliseconds', clock_timestamp())) * 1000 AS BIGINT))
  ON CONFLICT (name) DO NOTHING;
