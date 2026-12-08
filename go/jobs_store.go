package zaehlwerk

import (
	"context"
	"encoding/json"
	"sort"
	"strconv"
	"strings"
)

// The statements the jobs run, as in the TypeScript SDK's jobs-storage.ts.
// They are portable: `?` placeholders, ON CONFLICT upserts, integer ms.

const dimCols = "kind, name, props, referrer_host, country, device"

// dayGroup is one group of a day's raw events: dimensions, visitor hash
// and count.
type dayGroup struct {
	app, kind, name, props, referrerHost, country, device string
	visitor                                               *string
	events                                                int64
}

// hourRow is one `rollup_hour` row: an absolute count, never an increment.
type hourRow struct {
	app, kind, name, props, referrerHost, country, device string
	events                                                int64
}

// dayRow is one `rollup_day` row to write.
type dayRow struct {
	app, grouping, kind, name, props, referrerHost, country, device string
	events                                                          int64
	visitors                                                        *int64
}

// dayPurge is what day close removes besides the salt.
type dayPurge int

const (
	purgeNone dayPurge = iota
	purgeHashes
	purgeEvents
)

func appClause(app string) string {
	if app == "" {
		return ""
	}
	return " AND app = ?"
}

func appArgs(app string) []any {
	if app == "" {
		return nil
	}
	return []any{app}
}

// toInt64 reads a number a driver returned: int64, or text for BIGINT on
// some drivers.
func toInt64(v any) int64 {
	switch v := v.(type) {
	case int64:
		return v
	case int:
		return int64(v)
	case float64:
		return int64(v)
	case string:
		n, _ := strconv.ParseInt(v, 10, 64)
		return n
	case []byte:
		n, _ := strconv.ParseInt(string(v), 10, 64)
		return n
	}
	return 0
}

// canonicalProps is the stored props as JSON with the top-level keys
// sorted (UTF-16 order, as Array.prototype.sort), or "" for none.
//
// Go deliberately differs from today's TypeScript output for integer-like
// keys: a JavaScript object lists them first in numeric order, so
// TypeScript writes {"9":..,"10":..,"b":..}, while the spec's sort gives
// {"10":..,"9":..,"b":..}. TypeScript is the outlier (issue #185).
func canonicalProps(raw any) string {
	s := asString(raw)
	if s == "" {
		return ""
	}
	dec := json.NewDecoder(strings.NewReader(s))
	dec.UseNumber()
	tree, err := decodeOrdered(dec)
	if err != nil {
		return ""
	}
	obj, ok := tree.(*orderedObject)
	if !ok || len(obj.keys) == 0 {
		return ""
	}
	return writeSortedTop(obj)
}

func writeSortedTop(obj *orderedObject) string {
	idx := make([]int, len(obj.keys))
	for i := range idx {
		idx[i] = i
	}
	sort.SliceStable(idx, func(a, b int) bool { return lessUTF16(obj.keys[idx[a]], obj.keys[idx[b]]) })
	var b strings.Builder
	b.WriteByte('{')
	for n, i := range idx {
		if n > 0 {
			b.WriteByte(',')
		}
		b.WriteString(jsString(obj.keys[i]) + ":")
		writeJS(&b, obj.vals[i], false)
	}
	b.WriteByte('}')
	return b.String()
}

func (s *Store) getMeta(ctx context.Context, name string) (string, bool, error) {
	rows, err := s.db.Query(ctx, "SELECT value FROM "+s.prefix+"meta WHERE name = ?", name)
	if err != nil || len(rows) == 0 {
		return "", false, err
	}
	if rows[0]["value"] == nil {
		return "", false, nil
	}
	return asString(rows[0]["value"]), true, nil
}

// firstEventAtOrAfter is the smallest raw event ts >= from, optionally of
// one app ("" for all).
func (s *Store) firstEventAtOrAfter(ctx context.Context, from int64, app string) (int64, bool, error) {
	rows, err := s.db.Query(ctx, "SELECT MIN(ts) AS ts FROM "+s.prefix+"events WHERE ts >= ?"+appClause(app),
		append([]any{from}, appArgs(app)...)...)
	if err != nil || len(rows) == 0 || rows[0]["ts"] == nil {
		return 0, false, err
	}
	return toInt64(rows[0]["ts"]), true, nil
}

func (s *Store) advanceMetaSQL() string {
	p := s.prefix
	return "INSERT INTO " + p + "meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN CAST(" + p + "meta.value AS BIGINT) < CAST(excluded.value AS BIGINT) THEN excluded.value ELSE " + p + "meta.value END, updated_at = excluded.updated_at"
}

// advanceMeta moves a numeric meta value forward only.
func (s *Store) advanceMeta(ctx context.Context, db Executor, name string, value, now int64) error {
	_, err := db.Exec(ctx, s.advanceMetaSQL(), name, strconv.FormatInt(value, 10), now)
	return err
}

// rollupHour, in one transaction, aggregates the raw events of
// [bucket, bucket+1h), upserts them as absolute counts and moves the
// watermark forward to bucket.
func (s *Store) rollupHour(ctx context.Context, bucket int64, watermark string, now int64, app string) (int, error) {
	p := s.prefix
	n := 0
	err := s.db.Tx(ctx, func(tx Executor) error {
		groups, err := tx.Query(ctx,
			"SELECT app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, COUNT(*) AS events FROM "+p+"events WHERE ts >= ? AND ts < ?"+appClause(app)+" GROUP BY app, kind, name, props, referrer_host, country, device",
			append([]any{bucket, bucket + hourMS}, appArgs(app)...)...)
		if err != nil {
			return err
		}
		merged := map[string]*hourRow{}
		var keys []string
		for _, g := range groups {
			r := hourRow{
				app: asString(g["app"]), kind: asString(g["kind"]), name: asString(g["name"]),
				props: canonicalProps(g["props"]), referrerHost: asString(g["referrer_host"]),
				country: asString(g["country"]), device: asString(g["device"]), events: toInt64(g["events"]),
			}
			key := strings.Join([]string{r.app, r.kind, r.name, r.props, r.referrerHost, r.country, r.device}, "\x00")
			if have, ok := merged[key]; ok {
				have.events += r.events
				continue
			}
			merged[key] = &r
			keys = append(keys, key)
		}
		// Sorted, so concurrent writers take row locks in the same order.
		sort.Strings(keys)
		for _, k := range keys {
			r := merged[k]
			if _, err := tx.Exec(ctx,
				"INSERT INTO "+p+"rollup_hour (bucket, app, "+dimCols+", events) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, bucket, kind, name, props, referrer_host, country, device) DO UPDATE SET events = excluded.events",
				bucket, r.app, r.kind, r.name, r.props, r.referrerHost, r.country, r.device, r.events); err != nil {
				return err
			}
		}
		n = len(keys)
		return s.advanceMeta(ctx, tx, watermark, bucket, now)
	})
	return n, err
}

func (s *Store) deleteRollupHourBefore(ctx context.Context, ms int64, app string) (int64, error) {
	return s.db.Exec(ctx, "DELETE FROM "+s.prefix+"rollup_hour WHERE bucket < ?"+appClause(app), append([]any{ms}, appArgs(app)...)...)
}

func (s *Store) deleteRollupDayBefore(ctx context.Context, day, app string) (int64, error) {
	return s.db.Exec(ctx, "DELETE FROM "+s.prefix+"rollup_day WHERE day < ?"+appClause(app), append([]any{day}, appArgs(app)...)...)
}

func (s *Store) deleteEventsBefore(ctx context.Context, ms int64, app string) (int64, error) {
	return s.db.Exec(ctx, "DELETE FROM "+s.prefix+"events WHERE ts < ?"+appClause(app), append([]any{ms}, appArgs(app)...)...)
}

func dayEnd(day string) int64 { return dayStart(day) + dayMS }

// purge runs what day close removes up to `end` (exclusive).
func (s *Store) purge(ctx context.Context, db Executor, p dayPurge, end int64) (int64, error) {
	switch p {
	case purgeEvents:
		return db.Exec(ctx, "DELETE FROM "+s.prefix+"events WHERE ts < ?", end)
	case purgeHashes:
		return db.Exec(ctx, "UPDATE "+s.prefix+"events SET visitor = NULL WHERE ts < ? AND visitor IS NOT NULL", end)
	}
	return 0, nil
}

// closeDay claims day by moving the marker forward, reads the day's raw
// events grouped by dimensions and visitor, upserts the rows build makes
// of them, deletes the salts of day and earlier and purges as p says, all
// in one transaction. It returns false when the marker is already at or
// after day (closed by another run; nothing is done).
func (s *Store) closeDay(ctx context.Context, day, marker string, build func([]dayGroup) []dayRow, p dayPurge, now int64) (bool, error) {
	pre := s.prefix
	closed := false
	err := s.db.Tx(ctx, func(tx Executor) error {
		if _, err := tx.Exec(ctx, "INSERT INTO "+pre+"meta (name, value, updated_at) VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING", marker, now); err != nil {
			return err
		}
		// Takes the row lock: a concurrent claim of the same day waits,
		// then sees the new value and changes nothing.
		n, err := tx.Exec(ctx, "UPDATE "+pre+"meta SET value = ?, updated_at = ? WHERE name = ? AND (value IS NULL OR value < ?)", day, now, marker, day)
		if err != nil || n == 0 {
			return err
		}
		end := dayEnd(day)
		rows, err := tx.Query(ctx,
			"SELECT app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, visitor, COUNT(*) AS events FROM "+pre+"events WHERE ts >= ? AND ts < ? GROUP BY app, kind, name, props, referrer_host, country, device, visitor",
			end-dayMS, end)
		if err != nil {
			return err
		}
		groups := make([]dayGroup, len(rows))
		for i, r := range rows {
			g := dayGroup{
				app: asString(r["app"]), kind: asString(r["kind"]), name: asString(r["name"]),
				props: canonicalProps(r["props"]), referrerHost: asString(r["referrer_host"]),
				country: asString(r["country"]), device: asString(r["device"]), events: toInt64(r["events"]),
			}
			if r["visitor"] != nil {
				v := asString(r["visitor"])
				g.visitor = &v
			}
			groups[i] = g
		}
		for _, r := range build(groups) {
			var visitors any
			if r.visitors != nil {
				visitors = *r.visitors
			}
			if _, err := tx.Exec(ctx,
				"INSERT INTO "+pre+"rollup_day (day, app, grouping, "+dimCols+", events, visitors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, day, grouping, kind, name, props, referrer_host, country, device) DO UPDATE SET events = excluded.events, visitors = excluded.visitors",
				day, r.app, r.grouping, r.kind, r.name, r.props, r.referrerHost, r.country, r.device, r.events, visitors); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, "DELETE FROM "+pre+"salt WHERE day <= ?", day); err != nil {
			return err
		}
		if _, err := s.purge(ctx, tx, p, end); err != nil {
			return err
		}
		closed = true
		return nil
	})
	return closed && err == nil, err
}

// advanceDay moves a YYYY-MM-DD meta value forward only.
func (s *Store) advanceDay(ctx context.Context, name, day string, now int64) error {
	pre := s.prefix
	_, err := s.db.Exec(ctx,
		"INSERT INTO "+pre+"meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN "+pre+"meta.value IS NULL OR "+pre+"meta.value < excluded.value THEN excluded.value ELSE "+pre+"meta.value END, updated_at = excluded.updated_at",
		name, day, now)
	return err
}

// purgeThrough deletes the salts of day and earlier and purges as p says
// up to the end of day: late arrivals for days already closed.
func (s *Store) purgeThrough(ctx context.Context, day string, p dayPurge) error {
	if _, err := s.db.Exec(ctx, "DELETE FROM "+s.prefix+"salt WHERE day <= ?", day); err != nil {
		return err
	}
	_, err := s.purge(ctx, s.db, p, dayEnd(day))
	return err
}

// acquireLease takes the lease name for owner until expiresAt when it is
// free, released or expired at now. It is one statement, so one of several
// concurrent callers wins.
func (s *Store) acquireLease(ctx context.Context, name, owner string, now, expiresAt int64) (bool, error) {
	pre := s.prefix
	n, err := s.db.Exec(ctx,
		"INSERT INTO "+pre+"meta (name, value, expires_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at WHERE "+pre+"meta.expires_at IS NULL OR "+pre+"meta.expires_at <= ?",
		name, owner, expiresAt, now, now)
	return n == 1, err
}

// releaseLease releases the lease name if owner still holds it.
func (s *Store) releaseLease(ctx context.Context, name, owner string, now int64) error {
	_, err := s.db.Exec(ctx, "UPDATE "+s.prefix+"meta SET expires_at = NULL, updated_at = ? WHERE name = ? AND value = ?", now, name, owner)
	return err
}
