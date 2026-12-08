package zaehlwerk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// The jobs, ported from ts/packages/zaehlwerk/src/jobs: rollup, day close
// and retention. They give the same rows as the TypeScript SDK.

const (
	// RollupGraceMS is how long after an hour ends it counts as closed;
	// it absorbs clock skew.
	rollupGraceMS = 5 * 60_000
	// metaRollupHourLast is the `<prefix>meta` key of the hourly rollup
	// watermark; a job scoped to one app uses `<key>/<app>`.
	metaRollupHourLast = "job/rollup_hour/last"
	maxGrouped         = 4
)

func scopedKey(key, app string) string {
	if app == "" {
		return key
	}
	return key + "/" + app
}

func dayStart(day string) int64 {
	t, err := time.Parse("2006-01-02", day)
	if err != nil {
		return 0
	}
	return t.UnixMilli()
}

// RollupReport is what a rollup run did.
type RollupReport struct {
	// Skipped is true when the profile keeps no hourly rollups.
	Skipped bool
	// Hours is the number of hours for which rows were written.
	Hours int
	// From and To are the first and last hour bucket (ms) the watermark
	// moved over; nil when it did not move.
	From, To *int64
}

// rollup writes `rollup_hour` for every closed hour not rolled up yet.
// Idempotent and safe to run concurrently: counts are absolute upserts and
// the watermark only moves forward.
func rollup(ctx context.Context, s *Store, profile Profile, now int64, app string) (RollupReport, error) {
	if !profile.Rollups.Hour.Enabled {
		return RollupReport{Skipped: true}, nil
	}
	rep := RollupReport{}
	key := scopedKey(metaRollupHourLast, app)
	lastClosed := floorDiv(now-rollupGraceMS, hourMS)*hourMS - hourMS

	mark, has, err := s.getMeta(ctx, key)
	if err != nil {
		return rep, err
	}
	var watermark int64
	cursor := int64(-(1<<53 - 1))
	if has {
		watermark, _ = strconv.ParseInt(mark, 10, 64)
		cursor = watermark + hourMS
	}
	for {
		ts, ok, err := s.firstEventAtOrAfter(ctx, cursor, app)
		if err != nil {
			return rep, err
		}
		var bucket int64
		if ok {
			bucket = floorDiv(ts, hourMS) * hourMS
		}
		if !ok || bucket > lastClosed {
			// No events left in closed hours: move the watermark over the
			// empty tail, but only once it is anchored.
			anchored := has || rep.Hours > 0
			if anchored && lastClosed >= cursor {
				if err := s.advanceMeta(ctx, s.db, key, lastClosed, now); err != nil {
					return rep, err
				}
				if rep.From == nil {
					c := cursor
					rep.From = &c
				}
				l := lastClosed
				rep.To = &l
			}
			break
		}
		if _, err := s.rollupHour(ctx, bucket, key, now, app); err != nil {
			return rep, err
		}
		rep.Hours++
		if rep.From == nil {
			b := bucket
			rep.From = &b
		}
		b := bucket
		rep.To = &b
		cursor = bucket + hourMS
	}
	return rep, nil
}

// DayCloseReport is what a day close run did.
type DayCloseReport struct {
	// Days is the number of days closed by this run that had events.
	Days int
	// From and To are the first and last day closed, "" if none.
	From, To string
}

func purgeOf(p Profile) dayPurge {
	if p.RawRetention.DayClose {
		return purgeEvents
	}
	if p.Visitor.HashKept == "until_day_close" {
		return purgeHashes
	}
	return purgeNone
}

// compareBytes orders strings by their UTF-8 bytes.
func compareBytes(a, b string) int { return strings.Compare(a, b) }

// groupings returns every grouping of up to four members, each sorted in
// byte order.
func groupings(members []string) [][]string {
	seen := map[string]bool{}
	var sorted []string
	for _, m := range members {
		if !seen[m] {
			seen[m] = true
			sorted = append(sorted, m)
		}
	}
	sort.Strings(sorted)
	var out [][]string
	var walk func(start int, acc []string)
	walk = func(start int, acc []string) {
		out = append(out, acc)
		if len(acc) == maxGrouped {
			return
		}
		for i := start; i < len(sorted); i++ {
			next := append(append([]string{}, acc...), sorted[i])
			walk(i+1, next)
		}
	}
	walk(0, nil)
	return out
}

var moduleMemberRe = regexp.MustCompile(`^module\.\d+$`)

func isModuleMember(m string) bool { return moduleMemberRe.MatchString(m) }

// moduleOf is the module of a route template: its leading segments up to
// depth, stopping at a parameter or a wildcard; "/" when none is taken.
func moduleOf(route string, depth int) string {
	var taken []string
	path := strings.TrimPrefix(route, "/")
	for _, seg := range strings.Split(path, "/") {
		if len(taken) >= depth {
			break
		}
		if seg == "" || strings.HasPrefix(seg, ":") || strings.HasPrefix(seg, "*") {
			break
		}
		taken = append(taken, seg)
	}
	return "/" + strings.Join(taken, "/")
}

// parseDayProps reads stored props as keys in order with their values as
// dimension values: strings as they are, null as "", others as JSON.
func parseDayProps(props string) (map[string]string, []string) {
	out := map[string]string{}
	if props == "" {
		return out, nil
	}
	dec := json.NewDecoder(strings.NewReader(props))
	dec.UseNumber()
	tree, err := decodeOrdered(dec)
	obj, ok := tree.(*orderedObject)
	if err != nil || !ok {
		return out, nil
	}
	var keys []string
	for i, k := range obj.keys {
		var v string
		switch x := obj.vals[i].(type) {
		case nil:
			v = ""
		case string:
			v = x
		default:
			var b strings.Builder
			writeJS(&b, x, false)
			v = b.String()
		}
		if _, dup := out[k]; !dup {
			keys = append(keys, k)
		}
		out[k] = v
	}
	return out, keys
}

type dayCell struct {
	row      dayRow
	visitors map[string]bool
}

// buildDayRows makes the `rollup_day` rows of one day, per the grouping
// contract in spec/schema/README.md.
func buildDayRows(groups []dayGroup, base []string, extraPropKeys map[string]bool, hashed bool, moduleDepth int) []dayRow {
	parsed := make([]map[string]string, len(groups))
	keys := map[string]bool{}
	for k := range extraPropKeys {
		keys[k] = true
	}
	for i, g := range groups {
		p, ks := parseDayProps(g.props)
		parsed[i] = p
		for _, k := range ks {
			keys[k] = true
		}
	}
	members := append([]string{}, base...)
	for k := range keys {
		members = append(members, "prop."+k)
	}
	var all [][]string
	for _, ms := range groupings(members) {
		hasModule, hasKind, hasName := false, false, false
		for _, m := range ms {
			hasModule = hasModule || isModuleMember(m)
			hasKind = hasKind || m == "kind"
			hasName = hasName || m == "name"
		}
		if !hasModule || (hasKind && !hasName) {
			all = append(all, ms)
		}
	}
	cells := map[string]*dayCell{}
	var order []string
	for i, g := range groups {
		props := parsed[i]
		for _, ms := range all {
			hasModule := false
			for _, m := range ms {
				hasModule = hasModule || isModuleMember(m)
			}
			if hasModule && g.kind != "view" {
				continue
			}
			grouping := strings.Join(ms, ",")
			row := dayRow{app: g.app, grouping: grouping}
			propOut := map[string]string{}
			var propKeys []string
			for _, m := range ms {
				switch {
				case strings.HasPrefix(m, "prop."):
					v := props[m[5:]]
					if v != "" {
						propOut[m[5:]] = v
						propKeys = append(propKeys, m[5:])
					}
				case isModuleMember(m):
					row.name = moduleOf(g.name, moduleDepth)
				case m == "country":
					row.country = g.country
				case m == "device":
					row.device = g.device
				case m == "kind":
					row.kind = g.kind
				case m == "name":
					row.name = g.name
				case m == "referrer_host":
					row.referrerHost = g.referrerHost
				}
			}
			if len(propKeys) > 0 {
				// Members are sorted in UTF-8 byte order, but the props keys are
				// in UTF-16 code-unit order (spec, issue #185); the two differ
				// for U+E000..U+FFFF against astral characters.
				sort.SliceStable(propKeys, func(a, b int) bool { return lessUTF16(propKeys[a], propKeys[b]) })
				var b strings.Builder
				b.WriteByte('{')
				for n, k := range propKeys {
					if n > 0 {
						b.WriteByte(',')
					}
					b.WriteString(jsString(k) + ":" + jsString(propOut[k]))
				}
				b.WriteByte('}')
				row.props = b.String()
			}
			key := strings.Join([]string{row.app, grouping, row.kind, row.name, row.props, row.referrerHost, row.country, row.device}, "\x00")
			cell, ok := cells[key]
			if !ok {
				cell = &dayCell{row: row, visitors: map[string]bool{}}
				cells[key] = cell
				order = append(order, key)
			}
			cell.row.events += g.events
			if g.visitor != nil {
				cell.visitors[*g.visitor] = true
			}
		}
	}
	// Sorted, so concurrent writers take row locks in the same order.
	sort.Slice(order, func(a, b int) bool { return compareBytes(order[a], order[b]) < 0 })
	out := make([]dayRow, 0, len(order))
	for _, k := range order {
		c := cells[k]
		r := c.row
		if hashed {
			n := int64(len(c.visitors))
			r.visitors = &n
		}
		out = append(out, r)
	}
	return out
}

func baseMembers(p Profile, depth int) []string {
	m := []string{"device", "kind", "module." + strconv.Itoa(depth), "name"}
	if p.ReferrerHost {
		m = append(m, "referrer_host")
	}
	if p.Country.Allowed {
		m = append(m, "country")
	}
	return m
}

// dayCloseOptions are what day close needs besides the store.
type dayCloseOptions struct {
	profile Profile
	props   map[string][]string
	depth   int
}

// dayClose closes every day that has ended (plus the grace period) and is
// not closed yet: it writes `rollup_day` for every grouping the profile
// allows, deletes the day's salt and purges raw events or visitor hashes
// where the profile says so, all in one transaction per day. Idempotent
// and safe to run concurrently; a closed day is never recomputed.
func dayClose(ctx context.Context, s *Store, o dayCloseOptions, now int64) (DayCloseReport, error) {
	rep := DayCloseReport{}
	depth := o.depth
	if depth == 0 {
		depth = 1
	}
	purge := purgeOf(o.profile)
	base := baseMembers(o.profile, depth)
	propKeys := map[string]bool{}
	for _, ks := range o.props {
		for _, k := range ks {
			propKeys[k] = true
		}
	}
	hashed := len(o.profile.Visitor.Identity) > 0
	build := func(g []dayGroup) []dayRow { return buildDayRows(g, base, propKeys, hashed, depth) }

	lastClosable := UTCDay(floorDiv(now-rollupGraceMS, dayMS)*dayMS - dayMS)
	mark, has, err := s.getMeta(ctx, metaDayCloseLast)
	if err != nil {
		return rep, err
	}
	cursor := int64(-(1<<53 - 1))
	if has && mark != "" {
		cursor = dayStart(mark) + dayMS
	}
	for {
		ts, ok, err := s.firstEventAtOrAfter(ctx, cursor, "")
		if err != nil {
			return rep, err
		}
		if !ok {
			break
		}
		day := UTCDay(ts)
		if day > lastClosable {
			break
		}
		closed, err := s.closeDay(ctx, day, metaDayCloseLast, build, purge, now)
		if err != nil {
			return rep, err
		}
		if closed {
			rep.Days++
			if rep.From == "" {
				rep.From = day
			}
			rep.To = day
		}
		cursor = dayStart(day) + dayMS
	}
	// Days without events are closed by having nothing to close.
	if err := s.advanceDay(ctx, metaDayCloseLast, lastClosable, now); err != nil {
		return rep, err
	}
	return rep, s.purgeThrough(ctx, lastClosable, purge)
}

// RetentionReport is what a retention run deleted.
type RetentionReport struct {
	RollupHour, RollupDay, Events int64
}

// subtractMonths is ms minus whole calendar months in UTC; the day is
// clamped to the last day of the target month (31 Mar minus 1 month is
// 28 Feb).
func subtractMonths(ms int64, n int) int64 {
	d := time.UnixMilli(ms).UTC()
	total := d.Year()*12 + int(d.Month()) - 1 - n
	year := floorDivInt(total, 12)
	month := total - year*12
	last := time.Date(year, time.Month(month+2), 0, 0, 0, 0, 0, time.UTC).Day()
	day := d.Day()
	if day > last {
		day = last
	}
	return time.Date(year, time.Month(month+1), day, d.Hour(), d.Minute(), d.Second(), d.Nanosecond(), time.UTC).UnixMilli()
}

func floorDivInt(a, b int) int {
	q := a / b
	if (a%b != 0) && ((a < 0) != (b < 0)) {
		q--
	}
	return q
}

func limitOf(v *int, max int, name string) (int, error) {
	if v == nil {
		return max, nil
	}
	if *v < 0 {
		return 0, fmt.Errorf("retention.%s must be a non-negative integer", name)
	}
	if *v > max {
		return 0, fmt.Errorf("retention.%s is %d but the profile allows at most %d; it can only be shortened", name, *v, max)
	}
	return *v, nil
}

// retention deletes rollups and raw events older than their lifetime. Raw
// events are also kept while an hour is not rolled up or a day is not
// closed; `raw_retention: day_close` is day close's job.
func retention(ctx context.Context, s *Store, profile Profile, o Retention, now int64, app string) (RetentionReport, error) {
	var rep RetentionReport
	hourMonths, err := limitOf(o.RollupHourMonths, profile.Rollups.Hour.RetentionMonths, "rollupHourMonths")
	if err != nil {
		return rep, err
	}
	dayMonths, err := limitOf(o.RollupDayMonths, profile.Rollups.Day.RetentionMonths, "rollupDayMonths")
	if err != nil {
		return rep, err
	}
	raw := profile.RawRetention
	if o.RawDays != nil && raw.DayClose {
		return rep, errors.New("retention.rawDays is not allowed: the profile keeps raw events until day close")
	}
	rawDays := raw.Days
	if !raw.DayClose {
		if rawDays, err = limitOf(o.RawDays, raw.Days, "rawDays"); err != nil {
			return rep, err
		}
	}
	if rep.RollupHour, err = s.deleteRollupHourBefore(ctx, subtractMonths(now, hourMonths), app); err != nil {
		return rep, err
	}
	cutoffDay := UTCDay(subtractMonths(now, dayMonths))
	if rep.RollupDay, err = s.deleteRollupDayBefore(ctx, cutoffDay, app); err != nil {
		return rep, err
	}
	if raw.DayClose {
		return rep, nil
	}
	cutoff := now - int64(rawDays)*dayMS
	// Not rolled up yet: keep the raw events of every hour after the watermark.
	if profile.Rollups.Hour.Enabled {
		mark, has, err := s.getMeta(ctx, scopedKey(metaRollupHourLast, app))
		if err != nil {
			return rep, err
		}
		limit := int64(-(1 << 62))
		if has {
			n, _ := strconv.ParseInt(mark, 10, 64)
			limit = n + hourMS
		}
		cutoff = min(cutoff, limit)
	}
	// Not closed yet: keep every day after the last closed one.
	closed, has, err := s.getMeta(ctx, metaDayCloseLast)
	if err != nil {
		return rep, err
	}
	limit := int64(-(1 << 62))
	if has && closed != "" {
		limit = dayStart(closed) + dayMS
	}
	cutoff = min(cutoff, limit)
	if cutoff > -(1 << 62) {
		rep.Events, err = s.deleteEventsBefore(ctx, cutoff, app)
	}
	return rep, err
}
