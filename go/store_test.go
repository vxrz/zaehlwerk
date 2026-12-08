package zaehlwerk

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestRewritePlaceholders(t *testing.T) {
	for in, want := range map[string]string{
		"SELECT ? , ?":                         "SELECT $1 , $2",
		"SELECT '?' , ?":                       "SELECT '?' , $1",
		`SELECT "a?b" FROM t WHERE x = ?`:      `SELECT "a?b" FROM t WHERE x = $1`,
		"SELECT 'it''s ?', ?":                  "SELECT 'it''s ?', $1",
		"SELECT ? -- why?\nFROM t WHERE a = ?": "SELECT $1 -- why?\nFROM t WHERE a = $2",
		"SELECT /* ? */ ?":                     "SELECT /* ? */ $1",
		"SELECT 1":                             "SELECT 1",
	} {
		if got := rewritePlaceholders(in); got != want {
			t.Errorf("rewrite(%q) = %q; want %q", in, got, want)
		}
	}
}

func TestSplitStatements(t *testing.T) {
	got := splitStatements("-- header\n\nCREATE TABLE a (x INT);\n\n-- only a comment;\nINSERT INTO a VALUES (';');\n")
	if len(got) != 2 || !strings.HasPrefix(got[0], "-- header") || !strings.HasPrefix(got[1], "INSERT INTO a") {
		t.Fatalf("got %q", got)
	}
}

func TestInvalidPrefixIsRefused(t *testing.T) {
	for _, p := range []string{"Zw_", "a-b", "x; DROP TABLE y", strings.Repeat("a", 17)} {
		_, err := NewStore(nil, SQLite, p, nil)
		var se *StoreError
		if !errors.As(err, &se) || se.Code != "invalid_prefix" {
			t.Errorf("%q: got %v", p, err)
		}
	}
}

func newStore(t *testing.T, db *testDB, prefix string) (*Store, Executor) {
	t.Helper()
	ex := NewExecutor(db.DB, db.Dialect)
	s, err := NewStore(ex, db.Dialect, prefix, func() int64 { return refAt })
	if err != nil {
		t.Fatal(err)
	}
	return s, ex
}

func TestMigrateIsIdempotentAndHonoursThePrefix(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		ctx := context.Background()
		s, ex := newStore(t, db, "app_")
		first, err := s.Migrate(ctx)
		if err != nil || len(first) < 2 || first[0] != "0001_zw_init" {
			t.Fatalf("first: %v, %v", first, err)
		}
		second, err := s.Migrate(ctx)
		if err != nil || len(second) != 0 {
			t.Fatalf("second: %v, %v", second, err)
		}
		if _, err := ex.Query(ctx, "SELECT COUNT(*) AS n FROM app_events"); err != nil {
			t.Fatal(err)
		}
		if _, err := ex.Query(ctx, "SELECT COUNT(*) AS n FROM zw_events"); err == nil {
			t.Fatal("zw_events must not exist under the prefix app_")
		}
	})
}

func TestSaltsAreStableAndStayClosed(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		ctx := context.Background()
		s, ex := newStore(t, db, "")
		if _, err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		a, err := s.SaltFor(ctx, "2026-12-01")
		if err != nil || len(a) != 32 {
			t.Fatal(a, err)
		}
		b, _ := s.SaltFor(ctx, "2026-12-01")
		if string(a) != string(b) {
			t.Error("a day keeps its salt")
		}
		// Day close of 2026-12-01 deletes its salt and sets the marker.
		if _, err := ex.Exec(ctx, "DELETE FROM zw_salt WHERE day <= ?", "2026-12-01"); err != nil {
			t.Fatal(err)
		}
		if _, err := ex.Exec(ctx, "UPDATE zw_meta SET value = ? WHERE name = ?", "2026-12-01", metaDayCloseLast); err != nil {
			t.Fatal(err)
		}
		if got, err := s.SaltFor(ctx, "2026-12-01"); got != nil || err != nil {
			t.Errorf("a closed day has no salt: %v, %v", got, err)
		}
		if got, err := s.SaltFor(ctx, "2026-12-02"); got == nil || err != nil {
			t.Errorf("a later day gets one: %v, %v", got, err)
		}
	})
}

func TestStoreInsertEventKeepsNulls(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		ctx := context.Background()
		s, ex := newStore(t, db, "")
		if _, err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
		v := "abc"
		if err := s.InsertEvent(ctx, EventRow{TS: 1796083200000, App: "a", Kind: "view", Name: "/x", Visitor: &v, Device: "desktop"}); err != nil {
			t.Fatal(err)
		}
		rows, err := ex.Query(ctx, "SELECT ts, props, visitor, referrer_host, country, device FROM zw_events")
		if err != nil || len(rows) != 1 {
			t.Fatal(rows, err)
		}
		r := rows[0]
		if r["ts"] != int64(1796083200000) || r["props"] != nil || r["referrer_host"] != nil || r["country"] != nil || asString(r["visitor"]) != "abc" {
			t.Errorf("row: %v", r)
		}
	})
}

func TestTransactionsRollBackAndNest(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		ctx := context.Background()
		ex := NewExecutor(db.DB, db.Dialect)
		if _, err := ex.Exec(ctx, "CREATE TABLE tx_t (n INTEGER)"); err != nil {
			t.Fatal(err)
		}
		boom := errors.New("boom")
		err := ex.Tx(ctx, func(tx Executor) error {
			_, _ = tx.Exec(ctx, "INSERT INTO tx_t VALUES (?)", 1)
			_ = tx.Tx(ctx, func(in Executor) error {
				_, _ = in.Exec(ctx, "INSERT INTO tx_t VALUES (?)", 2)
				return boom
			})
			_, _ = tx.Exec(ctx, "INSERT INTO tx_t VALUES (?)", 3)
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		rows, _ := ex.Query(ctx, "SELECT n FROM tx_t ORDER BY n")
		if len(rows) != 2 || rows[0]["n"] != int64(1) || rows[1]["n"] != int64(3) {
			t.Fatalf("savepoint: %v", rows)
		}
		if err := ex.Tx(ctx, func(tx Executor) error {
			_, _ = tx.Exec(ctx, "INSERT INTO tx_t VALUES (?)", 4)
			return boom
		}); !errors.Is(err, boom) {
			t.Fatal(err)
		}
		rows, _ = ex.Query(ctx, "SELECT n FROM tx_t")
		if len(rows) != 2 {
			t.Fatalf("rollback: %v", rows)
		}
	})
}

func newZ(t *testing.T, db *testDB, cfg Config) *Zaehlwerk {
	t.Helper()
	cfg.Database, cfg.Dialect = db.DB, db.Dialect
	if cfg.Now == nil {
		cfg.Now = func() int64 { return refAt }
	}
	z, err := New(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { z.Close() })
	return z
}

func rowsOf(t *testing.T, db *testDB, q string) []Row {
	t.Helper()
	rows, err := NewExecutor(db.DB, db.Dialect).Query(context.Background(), q)
	if err != nil {
		t.Fatal(err)
	}
	return rows
}

func TestRecordAppliesTheViewRules(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		ctx := context.Background()
		z := newZ(t, db, Config{Profile: "product", App: "steward", RoutesExclude: []string{"/health*"}})
		h := func(ua string) http.Header { return http.Header{"User-Agent": {ua}} }
		page := RecordInput{Method: "GET", Route: "/processes/:id", Status: 200, ContentType: "text/html; charset=utf-8",
			Headers: h("Mozilla/5.0 (X11; Linux x86_64)"), RemoteAddress: "203.0.113.7:4711"}
		with := func(f func(*RecordInput)) RecordInput { in := page; f(&in); return in }
		reasons := map[string]RecordInput{
			"not_a_view": with(func(i *RecordInput) { i.ContentType = "application/json" }),
			"no_route":   with(func(i *RecordInput) { i.Route = "" }),
			"catch_all":  with(func(i *RecordInput) { i.Route = "/*" }),
			"excluded":   with(func(i *RecordInput) { i.Route = "/healthz" }),
			"bot":        with(func(i *RecordInput) { i.Headers = h("curl/8.0") }),
		}
		for want, in := range reasons {
			res, err := z.Record(ctx, in)
			if err != nil || res.Recorded || res.Reason != want {
				t.Errorf("%s: %+v, %v", want, res, err)
			}
		}
		in := with(func(i *RecordInput) {
			i.Headers.Set("Referer", "https://News.Example/a?b=1")
			i.Route = "/files/:path*"
		})
		if res, err := z.Record(ctx, in); err != nil || !res.Recorded {
			t.Fatalf("%+v, %v", res, err)
		}
		rows := rowsOf(t, db, "SELECT kind, name, referrer_host, device, country, visitor FROM zw_events")
		if len(rows) != 1 || asString(rows[0]["name"]) != "/files/*" || asString(rows[0]["referrer_host"]) != "news.example" ||
			rows[0]["country"] != nil || len(asString(rows[0]["visitor"])) != 32 {
			t.Fatalf("rows: %v", rows)
		}
	})
}

func TestTrackReadsThePersonOnlyWhereAllowed(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		ctx := WithRequest(context.Background(), Request{Headers: http.Header{"User-Agent": {"x"}}, RemoteAddress: "203.0.113.9", Request: "u-1"})
		z := newZ(t, db, Config{
			Profile: "workforce", App: "steward",
			Identify:            func(r any) string { return r.(string) },
			EventsWithoutPerson: []string{"monitor.ran"},
			Props:               map[string][]string{"monitor.ran": {"result"}},
		})
		for _, n := range []string{"monitor.ran", "report.exported"} {
			if err := z.Track(ctx, n, map[string]any{"result": "ok", "secret": "s"}); err != nil {
				t.Fatal(err)
			}
		}
		rows := rowsOf(t, db, "SELECT name, props, visitor FROM zw_events ORDER BY name")
		if len(rows) != 2 || rows[0]["visitor"] != nil || asString(rows[1]["visitor"]) == "" ||
			asString(rows[0]["props"]) != `{"result":"ok"}` || rows[1]["props"] != nil {
			t.Fatalf("rows: %v", rows)
		}
	})
}

func TestClientIP(t *testing.T) {
	hops := func(n int) *TrustProxy { return &TrustProxy{Hops: n} }
	cases := []struct {
		xff, remote string
		trust       *TrustProxy
		want        string
	}{
		{"198.51.100.1", "203.0.113.7:80", nil, "203.0.113.7"},
		{"198.51.100.1", "203.0.113.7", hops(1), "198.51.100.1"},
		{"198.51.100.9, 198.51.100.1", "203.0.113.7", hops(2), "198.51.100.9"},
		{"198.51.100.1", "203.0.113.7", hops(5), "203.0.113.7"},
		{"198.51.100.1, 203.0.113.7", "203.0.113.7", &TrustProxy{Addresses: []string{"203.0.113.7"}}, "198.51.100.1"},
		{"", "[2001:DB8::1]:443", nil, "2001:db8::1"},
		{"", "::ffff:192.0.2.1", nil, "192.0.2.1"},
		{"", "not an ip", nil, ""},
		// Two header lines are joined with ", ", as Node does.
		{strings.Join(http.Header{"X-Forwarded-For": {"198.51.100.9", "198.51.100.1"}}.Values("X-Forwarded-For"), ", "), "203.0.113.7", hops(2), "198.51.100.9"},
	}
	for _, c := range cases {
		if got := clientIP(c.xff, c.remote, c.trust); got != c.want {
			t.Errorf("clientIP(%q, %q) = %q; want %q", c.xff, c.remote, got, c.want)
		}
	}
}

func TestForwardedForUsesEveryHeaderLine(t *testing.T) {
	db := openSQLite(t)
	defer db.Close()
	ctx := context.Background()
	z := newZ(t, db, Config{Profile: "product", TrustProxy: &TrustProxy{Hops: 1}})
	in := func(lines ...string) RecordInput {
		return RecordInput{Method: "GET", Route: "/a", Status: 200, ContentType: "text/html",
			Headers: http.Header{"X-Forwarded-For": lines, "User-Agent": {"x"}}, RemoteAddress: "203.0.113.7"}
	}
	// The client is the last forwarded address, whether the proxies sent
	// one header line or two: both visitors are the same person.
	for _, r := range []RecordInput{in("198.51.100.1"), in("198.51.100.9", "198.51.100.1")} {
		if _, err := z.Record(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	rows := rowsOf(t, db, "SELECT visitor FROM zw_events")
	if len(rows) != 2 || asString(rows[0]["visitor"]) == "" || asString(rows[0]["visitor"]) != asString(rows[1]["visitor"]) {
		t.Fatalf("rows: %v", rows)
	}
}

func TestForwardedForWarnsOnce(t *testing.T) {
	db := openSQLite(t)
	defer db.Close()
	var warnings []Warning
	z := newZ(t, db, Config{Profile: "product", OnWarning: func(w Warning) { warnings = append(warnings, w) }})
	in := RecordInput{Method: "GET", Route: "/a", Status: 200, ContentType: "text/html",
		Headers: http.Header{"X-Forwarded-For": {"198.51.100.1"}}, RemoteAddress: "203.0.113.7"}
	for range 2 {
		if _, err := z.Record(context.Background(), in); err != nil {
			t.Fatal(err)
		}
	}
	if len(warnings) != 1 || warnings[0].Code != "forwarded_for_ignored" {
		t.Fatalf("warnings: %v", warnings)
	}
}

func TestRecordAfterDayCloseIsNotStored(t *testing.T) {
	db := openSQLite(t)
	defer db.Close()
	z := newZ(t, db, Config{Profile: "product"})
	ctx := context.Background()
	ex := NewExecutor(db.DB, db.Dialect)
	// Day close of 2026-12-01 has run.
	if _, err := ex.Exec(ctx, "INSERT INTO zw_meta (name, value, updated_at) VALUES (?, ?, 0)", metaDayCloseLast, "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	in := RecordInput{Method: "GET", Route: "/a", Status: 200, ContentType: "text/html",
		Headers: http.Header{"User-Agent": {"x"}}, RemoteAddress: "203.0.113.7"}
	res, err := z.Record(ctx, in)
	if err != nil || res.Recorded || res.Reason != "day_closed" {
		t.Fatalf("%+v, %v", res, err)
	}
	if n := len(rowsOf(t, db, "SELECT * FROM zw_events")); n != 0 {
		t.Fatalf("%d events stored", n)
	}
}
