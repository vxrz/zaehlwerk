/** Grace after an hour ends before it counts as closed; absorbs clock skew. */
export const ROLLUP_GRACE_MS = 5 * 60_000;

/**
 * `{{prefix}}meta` key of the hourly rollup watermark: the bucket (ms) of the
 * last rolled-up hour. A job scoped to one app uses `<key>/<app>`.
 */
export const META_ROLLUP_HOUR_LAST = 'job/rollup_hour/last';

/**
 * `{{prefix}}meta` key day close writes: the last closed day as
 * `YYYY-MM-DD`. Retention keeps the raw events of every later day, and of
 * all days while the key is absent.
 */
export const META_DAY_CLOSE_LAST = 'job/day_close/last';

/** The watermark key for a job run, optionally scoped to one app. */
export function scopedKey(key: string, app: string | undefined): string {
  return app === undefined ? key : `${key}/${app}`;
}

/**
 * `{{prefix}}meta` key the weekly digest writes: the Sunday (`YYYY-MM-DD`)
 * that ends the last week handed to `digest.weekly`.
 */
export const META_DIGEST_LAST = 'job/digest/last';
