package zaehlwerk

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

//go:embed testdata/jobs_parity.json
var parityJSON []byte

// The fixture is made by the TypeScript SDK: the same raw events, run
// through rollup, day close and retention as of 2026-12-02T01:00:00Z. Big
// tables are compared by row count and SHA-256 of their sorted lines
// (values joined by U+001F, NULL written as NULL).
type parityFile struct {
	Props  map[string][]string `json:"props"`
	Events []struct {
		TS           int64   `json:"ts"`
		App          string  `json:"app"`
		Kind         string  `json:"kind"`
		Name         string  `json:"name"`
		Props        *string `json:"props"`
		Visitor      *string `json:"visitor"`
		ReferrerHost *string `json:"referrer_host"`
		Country      *string `json:"country"`
		Device       string  `json:"device"`
	} `json:"events"`
	Cases []struct {
		Profile string `json:"profile"`
		Depth   int    `json:"depth"`
		Now     int64  `json:"now"`
		Tables  map[string]struct {
			Rows   int    `json:"rows"`
			SHA256 string `json:"sha256"`
		} `json:"tables"`
		Salts           []string          `json:"salts"`
		Meta            map[string]string `json:"meta"`
		RollupDayShown  []string          `json:"rollup_day_shown"`
		RollupHourShown []string          `json:"rollup_hour_shown"`
		EventsLeft      []string          `json:"events_left"`
	} `json:"cases"`
}

func cellLine(v any) string {
	switch v := v.(type) {
	case nil:
		return "NULL"
	case []byte:
		return string(v)
	case string:
		return v
	case int64:
		return strconv.FormatInt(v, 10)
	}
	return fmt.Sprint(v)
}

func tableLines(t *testing.T, ex Executor, table string, cols []string) []string {
	t.Helper()
	rows, err := ex.Query(context.Background(), "SELECT "+strings.Join(cols, ", ")+" FROM zw_"+table)
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, r := range rows {
		parts := make([]string, len(cols))
		for i, c := range cols {
			parts[i] = cellLine(r[c])
		}
		lines = append(lines, strings.Join(parts, "\x1f"))
	}
	sort.Strings(lines)
	return lines
}

func newManual(t *testing.T, db *testDB, cfg Config, now func() int64) *Zaehlwerk {
	t.Helper()
	cfg.Database, cfg.Dialect, cfg.Jobs, cfg.Now = db.DB, db.Dialect, "manual", now
	if cfg.App == "" {
		cfg.App = "steward"
	}
	z, err := New(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	return z
}

func TestJobsMatchTypeScript(t *testing.T) {
	var f parityFile
	if err := json.Unmarshal(parityJSON, &f); err != nil {
		t.Fatal(err)
	}
	for _, c := range f.Cases {
		t.Run(fmt.Sprintf("%s-depth%d", c.Profile, c.Depth), func(t *testing.T) {
			eachBackend(t, func(t *testing.T, db *testDB) {
				depth := c.Depth
				z := newManual(t, db, Config{Profile: c.Profile, Props: f.Props, ModulesDepth: &depth}, func() int64 { return c.Now })
				defer z.Close()
				ctx := context.Background()
				for _, e := range f.Events {
					row := EventRow{TS: e.TS, App: e.App, Kind: e.Kind, Name: e.Name, Visitor: e.Visitor,
						ReferrerHost: e.ReferrerHost, Country: e.Country, Device: e.Device}
					if e.Props != nil {
						row.Props = *e.Props
					}
					if err := z.store.InsertEvent(ctx, row); err != nil {
						t.Fatal(err)
					}
				}
				if _, err := z.RunJobs(ctx); err != nil {
					t.Fatal(err)
				}
				cols := map[string][]string{
					"rollup_hour": {"bucket", "app", "kind", "name", "props", "referrer_host", "country", "device", "events"},
					"rollup_day":  {"day", "app", "grouping", "kind", "name", "props", "referrer_host", "country", "device", "events", "visitors"},
					"events":      {"ts", "app", "kind", "name", "props", "visitor", "referrer_host", "country", "device"},
				}
				for table, want := range c.Tables {
					lines := tableLines(t, z.store.db, table, cols[table])
					sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
					if len(lines) != want.Rows || hex.EncodeToString(sum[:]) != want.SHA256 {
						t.Errorf("%s: %d rows, sha256 %x; TypeScript: %d rows, %s", table, len(lines), sum, want.Rows, want.SHA256)
					}
				}
				same := func(what string, got, want []string) {
					t.Helper()
					if strings.Join(got, "\n") != strings.Join(want, "\n") {
						t.Errorf("%s differ:\ngot  %q\nwant %q", what, got, want)
					}
				}
				same("hour rows", tableLines(t, z.store.db, "rollup_hour", cols["rollup_hour"]), c.RollupHourShown)
				same("events left", tableLines(t, z.store.db, "events", cols["events"]), c.EventsLeft)
				var shown []string
				want := map[string]bool{}
				for _, l := range c.RollupDayShown {
					want[strings.Split(l, "\x1f")[2]] = true
				}
				for _, l := range tableLines(t, z.store.db, "rollup_day", cols["rollup_day"]) {
					if want[strings.Split(l, "\x1f")[2]] {
						shown = append(shown, l)
					}
				}
				same("day rows of the listed groupings", shown, c.RollupDayShown)
				var salts []string
				for _, l := range tableLines(t, z.store.db, "salt", []string{"day"}) {
					salts = append(salts, l)
				}
				if len(salts)+len(c.Salts) > 0 && strings.Join(salts, ",") != strings.Join(c.Salts, ",") {
					t.Errorf("salts %v, TypeScript %v", salts, c.Salts)
				}
				for name, v := range c.Meta {
					got, _, err := z.store.getMeta(ctx, name)
					if err != nil || got != v {
						t.Errorf("meta %s = %q (%v), TypeScript %q", name, got, err, v)
					}
				}
			})
		})
	}
}

func TestSubtractMonthsAndModules(t *testing.T) {
	ms := func(s string) int64 { return mustParse(s) }
	for _, c := range []struct {
		from string
		n    int
		want string
	}{
		{"2026-03-31T10:00:00Z", 1, "2026-02-28T10:00:00Z"},
		{"2024-03-31T10:00:00Z", 1, "2024-02-29T10:00:00Z"},
		{"2026-01-15T00:00:00Z", 13, "2024-12-15T00:00:00Z"},
		{"2026-12-02T01:00:00.000Z", 0, "2026-12-02T01:00:00Z"},
		{"2026-02-01T00:00:00Z", 25, "2024-01-01T00:00:00Z"},
	} {
		if got := subtractMonths(ms(c.from), c.n); got != ms(c.want) {
			t.Errorf("%s - %d months = %s, want %s", c.from, c.n, time.UnixMilli(got).UTC(), c.want)
		}
	}
	for _, c := range []struct {
		route string
		depth int
		want  string
	}{
		{"/processes/:id", 1, "/processes"}, {"/audit/log/:id", 2, "/audit/log"}, {"/audit/log/:id", 1, "/audit"},
		{"/", 1, "/"}, {"/:id", 2, "/"}, {"/a/*", 3, "/a"}, {"/a/b/c", 2, "/a/b"},
	} {
		if got := moduleOf(c.route, c.depth); got != c.want {
			t.Errorf("moduleOf(%s, %d) = %s, want %s", c.route, c.depth, got, c.want)
		}
	}
}

func TestLeases(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		var clock atomic.Int64
		clock.Store(mustParse("2026-12-02T01:00:00Z"))
		z := newManual(t, db, Config{Profile: "product"}, clock.Load)
		defer z.Close()
		ctx := context.Background()
		now := clock.Load()
		// Another process holds the rollup lease: the job is skipped, the
		// others run.
		if ok, err := z.store.acquireLease(ctx, leaseRollup, "other", now, now+LeaseMS); !ok || err != nil {
			t.Fatal(ok, err)
		}
		rep, err := z.RunJobs(ctx)
		if err != nil || rep.Rollup.Ran || rep.Rollup.Reason != "leased" || !rep.DayClose.Ran || !rep.Retention.Ran {
			t.Fatalf("%+v %v", rep, err)
		}
		// Day close and retention released their leases; the held one stays.
		if ok, _ := z.store.acquireLease(ctx, leaseDayClose, "x", now, now+LeaseMS); !ok {
			t.Error("the day close lease was not released")
		}
		if ok, _ := z.store.acquireLease(ctx, leaseRollup, "x", now, now+LeaseMS); ok {
			t.Error("a held lease was taken")
		}
		// An expired lease is taken over, and only the owner releases.
		clock.Store(now + LeaseMS)
		if ok, _ := z.store.acquireLease(ctx, leaseRollup, "x", now+LeaseMS, now+2*LeaseMS); !ok {
			t.Error("an expired lease was not taken over")
		}
		_ = z.store.releaseLease(ctx, leaseRollup, "someone-else", now)
		if ok, _ := z.store.acquireLease(ctx, leaseRollup, "y", now+LeaseMS, now+2*LeaseMS); ok {
			t.Error("a lease was released by a non-owner")
		}
	})
}

// Two processes (two instances on one database) run the jobs at once: each
// job's lease lets one run at a time and the rows are those of one run.
func TestConcurrentRunsGiveOneRunsRows(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		now := func() int64 { return mustParse("2026-12-02T01:00:00Z") }
		a := newManual(t, db, Config{Profile: "product"}, now)
		defer a.Close()
		b := newManual(t, db, Config{Profile: "product"}, now)
		defer b.Close()
		ctx := context.Background()
		for i := 0; i < 20; i++ {
			v := fmt.Sprintf("v%d", i%4)
			if err := a.store.InsertEvent(ctx, EventRow{TS: mustParse("2026-12-01T09:10:00Z"), App: "steward", Kind: "view", Name: "/a", Visitor: &v, Device: "desktop"}); err != nil {
				t.Fatal(err)
			}
		}
		var wg sync.WaitGroup
		for i := 0; i < 8; i++ {
			z := []*Zaehlwerk{a, b}[i%2]
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := z.RunJobs(ctx); err != nil {
					t.Error(err)
				}
			}()
		}
		wg.Wait()
		rows, _ := a.store.db.Query(ctx, "SELECT events, visitors FROM zw_rollup_day WHERE grouping = 'kind'")
		if len(rows) != 1 || toInt64(rows[0]["events"]) != 20 || toInt64(rows[0]["visitors"]) != 4 {
			t.Fatalf("%v", rows)
		}
	})
}

func collectWarnings() (func(Warning), func() []Warning) {
	var mu sync.Mutex
	var got []Warning
	return func(w Warning) { mu.Lock(); got = append(got, w); mu.Unlock() },
		func() []Warning { mu.Lock(); defer mu.Unlock(); return append([]Warning{}, got...) }
}

func TestOverdueCheckOnRecordTrackAndStatus(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		var clock atomic.Int64
		clock.Store(mustParse("2026-12-01T13:00:00Z"))
		onWarn, warnings := collectWarnings()
		z := newManual(t, db, Config{Profile: "product", OnWarning: onWarn}, clock.Load)
		defer z.Close()
		ctx := context.Background()
		view := func() {
			t.Helper()
			if _, err := z.Record(ctx, RecordInput{Method: "GET", Route: "/a", Status: 200, ContentType: "text/html"}); err != nil {
				t.Fatal(err)
			}
			z.runner.idle()
		}
		view()
		if st, _ := z.Status(ctx); st.DayCloseOverdue || st.LastDayClose != nil || len(warnings()) != 0 {
			t.Fatalf("a fresh day is not overdue: %+v %v", st, warnings())
		}
		// The day ended three hours ago and nothing closed it.
		clock.Store(mustParse("2026-12-02T03:00:00Z"))
		if st, _ := z.Status(ctx); !st.DayCloseOverdue {
			t.Fatal("expected overdue")
		}
		if err := z.Track(ctx, "x", nil); err != nil {
			t.Fatal(err)
		}
		z.runner.idle()
		w := warnings()
		if len(w) != 1 || w[0].Code != "day_close_overdue" || w[0].LastDayClose != nil {
			t.Fatalf("%+v", w)
		}
		st, _ := z.Status(ctx)
		if st.DayCloseOverdue || st.LastDayClose == nil || *st.LastDayClose != "2026-12-01" {
			t.Fatalf("day close did not run: %+v", st)
		}
		// At most one check a minute, and one warning per overdue day.
		clock.Store(mustParse("2026-12-03T03:00:00Z"))
		view()
		view()
		if w := warnings(); len(w) != 2 || w[1].LastDayClose == nil || *w[1].LastDayClose != "2026-12-01" {
			t.Fatalf("%+v", w)
		}
		// Record is refused after Close.
		z.Close()
		if _, err := z.Record(ctx, RecordInput{Method: "GET", Route: "/a", Status: 200, ContentType: "text/html"}); !errors.Is(err, ErrClosed) {
			t.Fatalf("%v", err)
		}
		if _, err := z.RunJobs(ctx); !errors.Is(err, ErrClosed) {
			t.Fatalf("%v", err)
		}
	})
}

func TestSchedulerRunsOnItsTimerAndStops(t *testing.T) {
	db := openSQLite(t)
	defer db.Close()
	ctx := context.Background()
	cfg := Config{Profile: "product", App: "steward", Database: db.DB, Dialect: SQLite, Jobs: "manual"}
	z, err := New(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	v := "v1"
	if err := z.store.InsertEvent(ctx, EventRow{TS: time.Now().Add(-72 * time.Hour).UnixMilli(), App: "steward", Kind: "view", Name: "/a", Visitor: &v, Device: "desktop"}); err != nil {
		t.Fatal(err)
	}
	var ticks atomic.Int32
	r := newRunner(ctx, runnerDeps{
		store: z.store, profile: z.r.profile, auto: true, app: "steward",
		warn: func(w Warning) { t.Log(w.Message) }, clock: func() int64 { return time.Now().UnixMilli() },
		delay: func(int64) time.Duration { ticks.Add(1); return 5 * time.Millisecond },
	})
	r.start()
	deadline := time.Now().Add(5 * time.Second)
	for ticks.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if ticks.Load() < 3 {
		t.Fatal("the timer did not fire repeatedly")
	}
	for time.Now().Before(deadline) {
		rows, _ := z.store.db.Query(ctx, "SELECT COUNT(*) AS n FROM zw_rollup_day")
		if toInt64(rows[0]["n"]) > 0 {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	r.close()
	n := ticks.Load()
	time.Sleep(30 * time.Millisecond)
	if ticks.Load() != n {
		t.Error("the timer kept running after close")
	}
	rows, _ := z.store.db.Query(ctx, "SELECT COUNT(*) AS n FROM zw_rollup_day")
	if toInt64(rows[0]["n"]) == 0 {
		t.Error("the scheduler's first run did not close the day")
	}
	// A cancelled parent context stops it too.
	pctx, cancel := context.WithCancel(ctx)
	r2 := newRunner(pctx, runnerDeps{store: z.store, profile: z.r.profile, auto: true, warn: func(Warning) {},
		clock: func() int64 { return time.Now().UnixMilli() }, delay: func(int64) time.Duration { return time.Hour }})
	r2.start()
	cancel()
	r2.timer.Wait()
	r2.idle()
}

// Many requests at once with an overdue day close: one warning, one close,
// no data race.
func TestConcurrentRequestsStartDayCloseOnce(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		var clock atomic.Int64
		clock.Store(mustParse("2026-12-01T13:00:00Z"))
		onWarn, warnings := collectWarnings()
		z := newManual(t, db, Config{Profile: "product", OnWarning: onWarn}, clock.Load)
		defer z.Close()
		ctx := context.Background()
		for i := 0; i < 5; i++ {
			if _, err := z.Record(ctx, RecordInput{Method: "GET", Route: "/a", Status: 200, ContentType: "text/html"}); err != nil {
				t.Fatal(err)
			}
		}
		z.runner.idle()
		clock.Store(mustParse("2026-12-02T03:00:00Z"))
		var wg sync.WaitGroup
		for i := 0; i < 16; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, _ = z.Record(ctx, RecordInput{Method: "GET", Route: "/b", Status: 200, ContentType: "text/html"})
			}()
		}
		wg.Wait()
		z.runner.idle()
		if w := warnings(); len(w) != 1 {
			t.Fatalf("%+v", w)
		}
		if st, _ := z.Status(ctx); st.DayCloseOverdue {
			t.Fatal("still overdue")
		}
	})
}

func TestRetentionRules(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		now := mustParse("2026-12-02T01:00:00Z")
		three := 3
		z := newManual(t, db, Config{Profile: "product", Retention: Retention{RawDays: &three}}, func() int64 { return now })
		defer z.Close()
		ctx := context.Background()
		v := "v"
		for _, ts := range []string{"2026-11-20T09:00:00Z", "2026-11-30T09:00:00Z", "2026-12-01T09:00:00Z"} {
			if err := z.store.InsertEvent(ctx, EventRow{TS: mustParse(ts), App: "steward", Kind: "view", Name: "/a", Visitor: &v, Device: "desktop"}); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := z.RunJobs(ctx); err != nil {
			t.Fatal(err)
		}
		// rawDays 3: only the event of 2026-11-30 and later stay (cutoff 11-29 01:00).
		rows, _ := z.store.db.Query(ctx, "SELECT COUNT(*) AS n FROM zw_events")
		if toInt64(rows[0]["n"]) != 2 {
			t.Fatalf("%v", rows)
		}
		// A longer value than the profile allows is refused.
		long := 31
		_, err := retention(ctx, z.store, z.r.profile, Retention{RawDays: &long}, now, "")
		if err == nil || !strings.Contains(err.Error(), "at most 30") {
			t.Fatalf("%v", err)
		}
		_, err = retention(ctx, z.store, z.r.profile, Retention{RawDays: &three}, now, "")
		if err != nil {
			t.Fatal(err)
		}
	})
}

// Keys are sorted in UTF-16 order, as the spec says. TypeScript differs for
// integer-like keys today (issue #185); Go does not follow it.
func TestCanonicalPropsSortsKeysInUTF16Order(t *testing.T) {
	// U+1F600 (surrogates D83D DE00) sorts before U+FFFF in UTF-16 order.
	got := canonicalProps("{\"b\":1,\"9\":\"x\",\"10\":true,\"\uffff\":3,\"\U0001F600\":2}")
	want := "{\"10\":true,\"9\":\"x\",\"b\":1,\"\U0001F600\":2,\"\uffff\":3}"
	if got != want {
		t.Errorf("got %s, want %s", got, want)
	}
	if canonicalProps(`{}`) != "" || canonicalProps(`[1]`) != "" {
		t.Error("an empty or non-object value is no props")
	}
}

// Day close writes the keys of a cell's props in UTF-16 order, while the
// grouping stays in byte order: U+FFFF sorts before U+1F600 in UTF-8 and
// after it in UTF-16.
func TestDayCloseWritesPropKeysInUTF16Order(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		now := mustParse("2026-12-02T01:00:00Z")
		hi, astral := "￿", "\U0001F600"
		z := newManual(t, db, Config{Profile: "product", Props: map[string][]string{"e": {hi, astral}}}, func() int64 { return now })
		defer z.Close()
		ctx := context.Background()
		v := "v"
		props := "{" + jsString(hi) + ":\"a\"," + jsString(astral) + ":\"b\"}"
		if err := z.store.InsertEvent(ctx, EventRow{TS: mustParse("2026-12-01T09:00:00Z"), App: "steward", Kind: "event", Name: "e", Props: props, Visitor: &v, Device: "desktop"}); err != nil {
			t.Fatal(err)
		}
		if _, err := z.RunJobs(ctx); err != nil {
			t.Fatal(err)
		}
		rows, err := z.store.db.Query(ctx, "SELECT grouping, props FROM zw_rollup_day WHERE grouping = ?", "prop."+hi+",prop."+astral)
		if err != nil || len(rows) != 1 {
			t.Fatalf("%v %v", rows, err)
		}
		want := "{" + jsString(astral) + ":\"b\"," + jsString(hi) + ":\"a\"}"
		if got := asString(rows[0]["props"]); got != want {
			t.Errorf("props %s, want %s", got, want)
		}
	})
}
