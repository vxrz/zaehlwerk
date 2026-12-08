package zaehlwerk

// The cases of ts/packages/zaehlwerk/src/core/http.test.ts and
// dashboard.test.ts, run through Handler on both backends. The
// byte-for-byte comparison with the TypeScript SDK is http_parity_test.go.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/vxrz/zaehlwerk/go/internal/assets"
)

const (
	t1 = "2026-12-01T09:00:00Z"
	t2 = "2026-12-02T00:10:00Z"
	t3 = "2026-12-03T10:00:00Z"
)

type harness struct {
	t       *testing.T
	z       *Zaehlwerk
	clock   atomic.Int64
	mu      sync.Mutex
	entries []AccessEntry
	seen    []*http.Request
	warns   []Warning
}

// newHarness starts an instance whose Authorize grants rights and which
// keeps what OnAccess and OnWarning receive.
func newHarness(t *testing.T, db *testDB, profile string, rights []Action, mod func(*Config)) *harness {
	t.Helper()
	h := &harness{t: t}
	h.clock.Store(mustParse(t1))
	cfg := Config{
		Profile: profile,
		OnWarning: func(w Warning) {
			h.mu.Lock()
			h.warns = append(h.warns, w)
			h.mu.Unlock()
		},
		OnAccess: func(_ context.Context, e AccessEntry) error {
			h.mu.Lock()
			h.entries = append(h.entries, e)
			h.mu.Unlock()
			return nil
		},
		Authorize: func(r *http.Request, a Action) bool {
			h.mu.Lock()
			h.seen = append(h.seen, r)
			h.mu.Unlock()
			return slices.Contains(rights, a)
		},
	}
	if mod != nil {
		mod(&cfg)
	}
	h.z = newManual(t, db, cfg, h.clock.Load)
	t.Cleanup(func() { h.z.Close() })
	return h
}

var allRights = []Action{ActionView, ActionAdmin, ActionAudit}

// seeded is a workforce instance with six views of one route, the day
// closed.
func seeded(t *testing.T, db *testDB) *harness {
	t.Helper()
	h := newHarness(t, db, "workforce", allRights, func(c *Config) {
		c.Collector = &CollectorConfig{Routes: []string{"/processes/:id"}}
		c.Props = map[string][]string{"process.run_started": {"trigger"}}
		c.Events = []string{"report.exported"}
	})
	for u := 1; u <= 6; u++ {
		hd := http.Header{}
		hd.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0")
		_, err := h.z.Record(context.Background(), RecordInput{Method: "GET", Route: "/processes/:id", Status: 200,
			ContentType: "text/html", Headers: hd, RemoteAddress: "198.51.100." + string(rune('0'+u)), At: mustParse(t1)})
		if err != nil {
			t.Fatal(err)
		}
	}
	h.clock.Store(mustParse(t2))
	if _, err := h.z.RunJobs(context.Background()); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *harness) do(method, target, actor string, mod func(*http.Request)) *httptest.ResponseRecorder {
	h.t.Helper()
	r := httptest.NewRequest(method, "http://localhost"+target, nil)
	if actor != "" {
		r = r.WithContext(WithActor(r.Context(), actor))
	}
	if mod != nil {
		mod(r)
	}
	w := httptest.NewRecorder()
	h.z.Handler().ServeHTTP(w, r)
	return w
}

func (h *harness) get(target string) *httptest.ResponseRecorder { return h.do("GET", target, "", nil) }
func (h *harness) api(path string) *httptest.ResponseRecorder {
	return h.get("/zw/api/v1" + path)
}
func (h *harness) apiAs(actor, path string) *httptest.ResponseRecorder {
	return h.do("GET", "/zw/api/v1"+path, actor, nil)
}

func decode(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
		t.Fatalf("not JSON (%d): %s", w.Code, w.Body)
	}
	return m
}

// decodeRaw keeps each value as the text the handler wrote, so key order
// can be checked.
func decodeRaw(t *testing.T, w *httptest.ResponseRecorder) map[string]string {
	t.Helper()
	var m map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
		t.Fatalf("not JSON (%d): %s", w.Code, w.Body)
	}
	out := map[string]string{}
	for k, v := range m {
		out[k] = string(v)
	}
	return out
}

func wantStatus(t *testing.T, label string, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Errorf("%s: status %d, want %d (%s)", label, w.Code, status, w.Body)
	}
}

func wantBody(t *testing.T, label string, w *httptest.ResponseRecorder, body string) {
	t.Helper()
	if w.Body.String() != body {
		t.Errorf("%s: body %s, want %s", label, w.Body, body)
	}
}

func (h *harness) accessEntries(action string) []AccessEntry {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []AccessEntry
	for _, e := range h.entries {
		if action == "" || e.Action == action {
			out = append(out, e)
		}
	}
	return out
}

func TestHandlerRoutesExactlyAndSetsHeaders(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, nil)
		for _, p := range []string{
			"/zw/api/v1/other", "/zw/api/v1/meta/", "/zw/collect", "/x", "/zw/api/v1/", "/zw/api",
			"//zw/api/v1/meta", "/zw//api/v1/meta", "/zw/api/v1/meta//", "/zw/api/../api/v1/meta",
			"/zw/api/v1/../v1/meta", "/zw/api/v1%2Fmeta", "/zw%2Fapi/v1/meta", "/zw/api/v1/m%65ta",
			"/zw/./api/v1/meta", "/ZW/api/v1/meta", "/zw/dashboard.js/", "/zw/theme.css", "/zw//",
			"/zw/%2e%2e/zw/", "/zw/dashboard.js/..", "/zw/../zw/dashboard.js", "/zw/%2e%2e%2fdashboard.js",
		} {
			w := h.get(p)
			wantStatus(t, p, w, 404)
			wantBody(t, p, w, `{"error":"not_found"}`)
		}
		for _, m := range []string{"POST", "HEAD", "DELETE", "PUT"} {
			for _, p := range []string{"/zw/api/v1/stats", "/zw/", "/zw/dashboard.js"} {
				w := h.do(m, p, "", nil)
				wantStatus(t, m+" "+p, w, 405)
				if w.Header().Get("Allow") != "GET" {
					t.Errorf("%s %s: Allow %q", m, p, w.Header().Get("Allow"))
				}
			}
		}
		w := h.api("/meta")
		if got := w.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
			t.Errorf("content-type %q", got)
		}
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("cache-control %q", got)
		}
	})
}

func TestHandlerChecksAuthorizationFirst(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		none := newHarness(t, db, "product", nil, nil)
		for _, p := range []string{"/meta", "/stats?bogus=1", "/access-log?limit=x"} {
			w := none.api(p)
			wantStatus(t, p, w, 403)
			wantBody(t, p, w, `{"error":"forbidden"}`)
		}
		if len(none.accessEntries("")) != 0 {
			t.Error("a refused request was logged")
		}
		onlyView := newHarness(t, db, "product", []Action{ActionView}, nil)
		wantStatus(t, "view meta", onlyView.api("/meta"), 200)
		wantStatus(t, "view access-log", onlyView.api("/access-log"), 403)
		for _, right := range []Action{ActionAudit, ActionAdmin} {
			h := newHarness(t, db, "product", []Action{right}, nil)
			wantStatus(t, string(right)+" access-log", h.api("/access-log"), 200)
			wantStatus(t, string(right)+" meta", h.api("/meta"), 403)
		}
		// Without Authorize everything is denied.
		denied := newHarness(t, db, "product", nil, func(c *Config) { c.Authorize = nil })
		wantStatus(t, "no authorize", denied.api("/meta"), 403)
	})
}

func TestHandlerHandsAuthorizeTheRequest(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, nil)
		r := httptest.NewRequest("GET", "http://localhost/zw/api/v1/meta", nil)
		h.z.Handler().ServeHTTP(httptest.NewRecorder(), r)
		if len(h.seen) == 0 {
			t.Fatal("authorize was not asked")
		}
		for _, s := range h.seen {
			if s != r {
				t.Error("authorize got another request")
			}
		}
	})
}

func TestHandlerAnswers500WithoutDetailWhenAuthorizePanics(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", nil, func(c *Config) {
			c.Authorize = func(*http.Request, Action) bool { panic("secret db password") }
		})
		for _, p := range []string{"/meta", "/stats?metrics=events&period=1d", "/access-log"} {
			w := h.api(p)
			wantStatus(t, p, w, 500)
			wantBody(t, p, w, `{"error":"internal"}`)
		}
	})
}

func TestHandlerAnswers503AfterClose(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, func(c *Config) {
			c.Collector = &CollectorConfig{}
		})
		h.z.Close()
		for _, p := range []string{"/zw/api/v1/meta", "/zw/", "/zw/dashboard.js", "/zw/collect"} {
			method := "GET"
			if strings.HasSuffix(p, "collect") {
				method = "POST"
			}
			w := h.do(method, p, "", nil)
			wantStatus(t, p, w, 503)
			wantBody(t, p, w, `{"error":"unavailable"}`)
		}
	})
}

func TestMetaListsProfileRightsRoutesAndEvents(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := seeded(t, db)
		m := decodeRaw(t, h.api("/meta"))
		want := map[string]string{
			"profile": `"workforce"`, "app": `"steward"`, "k": `5`, "granularities": `["day"]`,
			"dimensions":      `["kind","name","route","module","device","prop.trigger"]`,
			"modules":         `{"depth":1}`,
			"max_period_days": `366`, "last_day_close": `"2026-12-01"`,
			"rights":     `{"view":true,"admin":true,"audit":true}`,
			"access_log": `true`, "access_log_exportable": `true`, "collector": `true`, "collector_rejected": `0`,
			"routes": `["/processes/:id"]`, "events": `["process.run_started","report.exported"]`,
		}
		for k, v := range want {
			got := m[k]
			if string(got) != v {
				t.Errorf("meta.%s = %s, want %s", k, got, v)
			}
		}
		ret := m["retention"]
		if string(ret) != `{"raw_days":"day_close","rollup_hour_months":null,"rollup_day_months":25}` {
			t.Errorf("retention %s", ret)
		}
		limited := newHarness(t, db, "product", []Action{ActionView}, nil)
		l := decodeRaw(t, limited.api("/meta"))
		for k, v := range map[string]string{
			"rights": `{"view":true,"admin":false,"audit":false}`, "granularities": `["day","hour"]`,
			"access_log_exportable": `false`, "routes": `[]`, "collector": `false`,
		} {
			got := l[k]
			if string(got) != v {
				t.Errorf("limited meta.%s = %s, want %s", k, got, v)
			}
		}
	})
}

func TestStatsMapsParametersOntoAQuestion(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := seeded(t, db)
		h.clock.Store(mustParse(t3))
		q := "/stats?metrics=events,visitors&dimension=route&filter.device=desktop&granularity=day&period=2d"
		w := h.apiAs("anna", q)
		wantStatus(t, "stats", w, 200)
		if m := decode(t, w); m["profile"] != "workforce" || m["k"] != float64(5) {
			t.Errorf("answer %v", m)
		}
		plain := h.api("/stats?metrics=events,visitors&dimension=route&granularity=day&period=2d")
		if !strings.Contains(plain.Body.String(), `{"route":"/processes/:id","bucket":"2026-12-01T00:00:00Z","events":6,"visitors":6}`) {
			t.Errorf("no row for the day: %s", plain.Body)
		}
		stats := h.accessEntries("stats")
		if len(stats) < 1 || stats[0].Actor != "anna" {
			t.Fatalf("access entries %v", stats)
		}
		shape, _ := stats[0].Question.MarshalJSON()
		if string(shape) != `{"metrics":["events","visitors"],"period":{"from":"2026-12-01","to":"2026-12-02"},"dimensions":["route"],"granularity":"day","filters":{"device":["desktop"]}}` {
			t.Errorf("logged question %s", shape)
		}
		for _, p := range []string{
			"/stats?metrics=events&dimension=route&dimension=device&period=2026-12-01..2026-12-01",
			"/stats?metrics=events&from=2026-12-01&to=2026-12-01",
			"/stats?metrics=events%2Cvisitors&period=1d&dimension=+route+",
		} {
			wantStatus(t, p, h.get("/zw/api/v1"+p), 200)
		}
		ident := newHarness(t, db, "product", allRights, func(c *Config) { c.Identify = func(any) string { return "u-admin" } })
		ident.api("/stats?metrics=events&period=1d")
		if e := ident.accessEntries("stats"); len(e) != 1 || e[0].Actor != "u-admin" {
			t.Errorf("identify: %v", e)
		}
		anon := newHarness(t, db, "product", allRights, nil)
		anon.api("/stats?metrics=events&period=1d")
		if e := anon.accessEntries("stats"); len(e) != 1 || e[0].Actor != "anonymous" {
			t.Errorf("default actor: %v", e)
		}
	})
}

func TestStatsRefusesWhatTheProfileForbidsAndMalformedInput(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := seeded(t, db)
		p := "period=2026-12-01..2026-12-01"
		w := h.api("/stats?metrics=events&dimension=country&" + p)
		wantStatus(t, "country", w, 403)
		if decode(t, w)["error"] != "not_allowed_by_profile" {
			t.Errorf("%s", w.Body)
		}
		wantStatus(t, "hour", h.api("/stats?metrics=events&granularity=hour&"+p), 403)
		asked := len(h.accessEntries(""))
		for _, path := range []string{
			"/stats", "/stats?" + p, "/stats?metrics=events", "/stats?metrics=events&" + p + "&from=2026-12-01&to=2026-12-01",
			"/stats?metrics=events&period=0d", "/stats?metrics=events&period=1w", "/stats?metrics=events&period=2026-13-01..2026-13-02",
			"/stats?metrics=events&from=2026-12-01", "/stats?metrics=events&metrics=&" + p, "/stats?metrics=events&" + p + "&extra=1",
			"/stats?metrics=events&" + p + "&period=1d", "/stats?metrics=events&" + p + "&filter.device=a&filter.device=b",
			"/stats?metrics=events&" + p + "&filter.device=", "/stats?metrics=events&" + p + "&filter.constructor=a",
			"/stats?metrics=events&" + p + "&filter.=a", "/stats?metrics=events&" + p + "&granularity=day&granularity=day",
			"/stats?metrics=events&period=800000d", "/stats?metrics=events&period=1d&dimension=,",
			"/stats?metrics=%20&" + p,
		} {
			w := h.api(path)
			wantStatus(t, path, w, 400)
			m := decode(t, w)
			if m["error"] != "invalid_question" || m["message"] == nil {
				t.Errorf("%s: %s", path, w.Body)
			}
		}
		if got := len(h.accessEntries("")); got != asked {
			t.Errorf("malformed requests were logged: %d entries, %d before", got, asked)
		}
		wantStatus(t, "bogus metric", h.api("/stats?metrics=bogus&"+p), 400)
		wantStatus(t, "three dimensions", h.api("/stats?metrics=events&dimension=name,route,device&"+p), 400)
		// A period running backwards passes the cap and is refused by Ask.
		w = h.api("/stats?metrics=events&from=2026-12-02&to=2026-12-01")
		wantStatus(t, "backwards", w, 400)
		wantStatus(t, "kind with route", h.api("/stats?metrics=events&dimension=route&filter.kind=view&"+p), 400)
		k := h.api("/stats?metrics=events&dimension=kind&" + p)
		wantStatus(t, "kind", k, 200)
		if !strings.Contains(k.Body.String(), `"rows":[{"kind":"view","events":6}]`) {
			t.Errorf("kind: %s", k.Body)
		}
	})
}

func TestStatsMessagesMatchTypeScript(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, func(c *Config) { c.MaxPeriodDays = 7 })
		h.clock.Store(mustParse(t3))
		for path, msg := range map[string]string{
			"/stats":                                                "metrics is required",
			"/stats?metrics=events":                                 "give either period, or from and to",
			"/stats?metrics=events&period=0d":                       "period must cover at least one day",
			"/stats?metrics=events&period=x":                        "period must be <N>d or <from>..<to>",
			"/stats?metrics=events&from=2026-12-01":                 "from and to go together",
			"/stats?metrics=events&period=1d&extra=1":               "unknown parameter extra",
			"/stats?metrics=events&period=1d&period=2d":             "period is given more than once",
			"/stats?metrics=events&metrics=&period=1d":              "metrics has an empty value",
			"/stats?metrics=events&period=1d&filter.a=":             "filter.a needs a dimension and a value",
			"/stats?metrics=events&period=1d&filter.a=1&filter.a=2": "filter.a is given more than once",
			"/stats?metrics=events&period=1d&filter.toString=1":     "filter.toString is given more than once",
			"/stats?metrics=events&from=2026-02-30&to=2026-03-01":   "2026-02-30 is not a date, expected YYYY-MM-DD",
			"/stats?metrics=events&from=2026-1-1&to=2026-12-01":     "2026-1-1 is not a date, expected YYYY-MM-DD",
			"/stats?metrics=events&period=8d":                       "the period covers 8 days; the longest allowed is 7 (maxPeriodDays)",
			"/stats?metrics=events&period=800000d":                  "-000164-08 is not a date, expected YYYY-MM-DD",
		} {
			w := h.api(path)
			wantStatus(t, path, w, 400)
			if got := decode(t, w)["message"]; got != msg {
				t.Errorf("%s: message %q, want %q", path, got, msg)
			}
		}
		wantStatus(t, "7d", h.api("/stats?metrics=events&period=7d"), 200)
		for _, q := range []string{"period=2026-01-01..2026-12-31", "from=2026-11-01&to=2026-11-08"} {
			w := h.api("/stats?metrics=events&" + q)
			wantStatus(t, q, w, 400)
			if !strings.Contains(w.Body.String(), "7") {
				t.Errorf("%s: %s", q, w.Body)
			}
		}
		// The cap is the API's: Ask takes any period.
		_, err := h.z.Ask(context.Background(), "x", Question{Metrics: []string{"events"}, Period: Period{From: "2026-01-01", To: "2026-12-01"}})
		if err != nil {
			t.Errorf("Ask: %v", err)
		}
	})
}

type logPage struct {
	Entries []struct {
		At, Actor, Action, Question string
		Outcome                     *string
	}
	Next *string
}

func (h *harness) logPage(actor, query string) logPage {
	h.t.Helper()
	var p logPage
	w := h.apiAs(actor, "/access-log"+query)
	if w.Code != 200 {
		h.t.Fatalf("access-log%s: %d %s", query, w.Code, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
		h.t.Fatal(err)
	}
	return p
}

func actors(p logPage) []string {
	out := []string{}
	for _, e := range p.Entries {
		out = append(out, e.Actor)
	}
	return out
}

func TestAccessLogPagesNewestFirstAndLogsTheRead(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := seeded(t, db)
		for i := 0; i < 3; i++ {
			h.apiAs("a"+string(rune('0'+i)), "/stats?metrics=events&period=2026-12-01..2026-12-01")
		}
		p1 := h.logPage("auditor", "?limit=2")
		if got := strings.Join(actors(p1), ","); got != "auditor,a2" {
			t.Fatalf("page 1: %s", got)
		}
		if !strings.HasSuffix(p1.Entries[0].At, "Z") || len(p1.Entries[0].At) != len("2026-12-02T00:10:00.000Z") {
			t.Errorf("at %q", p1.Entries[0].At)
		}
		if p1.Next == nil {
			t.Fatal("no next")
		}
		p2 := h.logPage("auditor", "?limit=2&before="+*p1.Next)
		if got := strings.Join(actors(p2), ","); got != "a1,a0" || p2.Next != nil {
			t.Errorf("page 2: %s, next %v", got, p2.Next)
		}
		if p1.Entries[0].Action != "access_log" {
			t.Errorf("action %q", p1.Entries[0].Action)
		}
		if n := len(h.accessEntries("access_log")); n != 2 {
			t.Errorf("%d reads handed to OnAccess", n)
		}
		for _, q := range []string{"limit=0", "limit=1001", "limit=1.5", "limit=%2B1", "before=x", "before=0", "format=xml", "a=1", "limit=1&limit=2"} {
			wantStatus(t, q, h.api("/access-log?"+q), 400)
		}
	})
}

func TestAccessLogFiltersByActorAndOutcome(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := seeded(t, db)
		h.apiAs("anna", "/stats?metrics=events&period=2026-12-01..2026-12-01")
		h.apiAs("anna", "/stats?metrics=events&dimension=country&period=1d")
		h.apiAs("bert", "/stats?metrics=events&dimension=route,kind&period=1d")
		all := h.logPage("auditor", "")
		var got []string
		for _, e := range all.Entries {
			o := "null"
			if e.Outcome != nil {
				o = *e.Outcome
			}
			got = append(got, e.Actor+":"+o)
		}
		if strings.Join(got, " ") != "auditor:answered bert:invalid_question anna:not_allowed_by_profile anna:answered" {
			t.Errorf("entries: %v", got)
		}
		if n := len(h.logPage("auditor", "?actor=anna").Entries); n != 2 {
			t.Errorf("actor=anna: %d", n)
		}
		if o := h.logPage("auditor", "?actor=anna&outcome=answered").Entries; len(o) != 1 || *o[0].Outcome != "answered" {
			t.Errorf("anna answered: %v", o)
		}
		if a := actors(h.logPage("auditor", "?outcome=invalid_question")); strings.Join(a, ",") != "bert" {
			t.Errorf("invalid_question: %v", a)
		}
		for _, q := range []string{"?actor=ann", "?actor=%25"} {
			if e := h.logPage("auditor", q).Entries; len(e) != 0 {
				t.Errorf("%s matched %v", q, e)
			}
		}
		first := h.logPage("auditor", "?actor=anna&limit=1")
		second := h.logPage("auditor", "?actor=anna&limit=1&before="+*first.Next)
		if len(second.Entries) != 1 || *second.Entries[0].Outcome != "answered" || second.Next != nil {
			t.Errorf("paging with a filter: %+v", second)
		}
		var shapes []string
		for _, e := range h.accessEntries("access_log")[:3] {
			shapes = append(shapes, e.Read.shape())
		}
		if strings.Join(shapes, "\n") != `{"format":"json","limit":100}`+"\n"+`{"format":"json","limit":100,"actor":"anna"}`+"\n"+
			`{"format":"json","limit":100,"actor":"anna","outcome":"answered"}` {
			t.Errorf("shapes: %v", shapes)
		}
		for _, q := range []string{"actor=", "actor=a&actor=b", "outcome=maybe", "outcome=", "outcome=answered&outcome=answered", "outcome=ANSWERED"} {
			wantStatus(t, q, h.api("/access-log?"+q), 400)
		}
	})
}

func TestAccessLogCSVDefusesFormulasAndOnlyWhereTheProfileSays(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := seeded(t, db)
		h.apiAs(`=HYPERLINK("x")`, "/stats?metrics=events&period=2026-12-01..2026-12-01")
		w := h.get("/zw/api/v1/access-log?format=csv")
		wantStatus(t, "csv", w, 200)
		for k, v := range map[string]string{
			"Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="zaehlwerk-access-log.csv"`,
			"Cache-Control": "no-store",
		} {
			if w.Header().Get(k) != v {
				t.Errorf("%s: %q", k, w.Header().Get(k))
			}
		}
		if w.Header().Get("X-Zaehlwerk-Next") != "" {
			t.Error("next header on the last page")
		}
		lines := strings.Split(w.Body.String(), "\r\n")
		if lines[0] != "at,actor,action,outcome,question" || lines[len(lines)-1] != "" {
			t.Errorf("csv: %q", lines)
		}
		if !strings.Contains(lines[2], `"'=HYPERLINK(""x"")"`) || !strings.Contains(lines[2], `,stats,answered,"{""metrics""`) {
			t.Errorf("line 2: %s", lines[2])
		}
		paged := h.get("/zw/api/v1/access-log?format=csv&limit=1")
		if paged.Header().Get("X-Zaehlwerk-Next") == "" {
			t.Error("no next header")
		}
	})
}

func TestAccessLogCSVIsRefusedWhereTheProfileDoesNotExport(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		product := newHarness(t, db, "product", allRights, nil)
		no := product.apiAs("curious-admin", "/access-log?format=csv")
		wantStatus(t, "refused csv", no, 403)
		if decode(t, no)["error"] != "not_allowed_by_profile" {
			t.Errorf("%s", no.Body)
		}
		entries := product.accessEntries("")
		if len(entries) != 1 || entries[0].Actor != "curious-admin" || entries[0].Action != "access_log" ||
			entries[0].Outcome != "not_allowed_by_profile" || entries[0].Read.Format != "csv" {
			t.Errorf("refused read: %+v", entries)
		}
		page := product.logPage("", "")
		if got := strings.Join(actors(page), ","); got != "anonymous,curious-admin" {
			t.Errorf("log: %s", got)
		}
	})
}

func TestAccessLogOffIsRefused(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		off := newHarness(t, db, "public-site", allRights, func(c *Config) { f := false; c.AccessLog = &f })
		w := off.api("/access-log")
		wantStatus(t, "off", w, 403)
		if m := decode(t, w); m["error"] != "not_allowed_by_profile" || m["message"] != "the access log is off" {
			t.Errorf("%s", w.Body)
		}
		// Refused reads still reach OnAccess, and nothing is stored.
		if n := len(off.accessEntries("access_log")); n != 1 {
			t.Errorf("OnAccess got %d reads", n)
		}
		var n int64
		if err := db.DB.QueryRow("SELECT COUNT(*) FROM zw_access_log").Scan(&n); err != nil || n != 0 {
			t.Errorf("stored %d rows, %v", n, err)
		}
	})
}

func TestCSVCell(t *testing.T) {
	for in, want := range map[string]string{
		"plain": "plain", "a,b": `"a,b"`, `say "hi"`: `"say ""hi"""`, "line\nbreak": "\"line\nbreak\"",
		"=1": "'=1", "+1": "'+1", "-1": "'-1", "@x": "'@x", "\tx": "'\tx", "\rx": "\"'\rx\"",
	} {
		if got := csvCell(in); got != want {
			t.Errorf("csvCell(%q) = %q, want %q", in, got, want)
		}
	}
}

// A request a server cannot send can still be built by hand: nothing from
// it may end a header line.
func TestNoInputReachesAHeaderUnencoded(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, nil)
		r := httptest.NewRequest("GET", "http://localhost/zw", nil)
		r.URL.RawQuery = "a=b\r\nSet-Cookie: x=1&c=\"d\" <e>'f'#g é"
		w := httptest.NewRecorder()
		h.z.Handler().ServeHTTP(w, r)
		wantStatus(t, "redirect", w, 308)
		loc := w.Header().Get("Location")
		if strings.ContainsAny(loc, "\r\n \"<>'") || loc != "/zw/?a=b%0D%0ASet-Cookie:%20x=1&c=%22d%22%20%3Ce%3E%27f%27%23g%20%C3%A9" {
			t.Errorf("Location %q", loc)
		}
		for k, v := range w.Header() {
			for _, s := range v {
				if strings.ContainsAny(s, "\r\n") {
					t.Errorf("header %s: %q", k, s)
				}
			}
		}
	})
}

func TestDashboardPage(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", nil, func(c *Config) {
			c.Authorize = func(*http.Request, Action) bool { panic("authorize must not be called for the dashboard") }
		})
		w := h.get("/zw/")
		wantStatus(t, "page", w, 200)
		for k, v := range map[string]string{
			"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
			"Referrer-Policy":         "no-referrer",
			"Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
		} {
			if w.Header().Get(k) != v {
				t.Errorf("%s: %q", k, w.Header().Get(k))
			}
		}
		html := w.Body.String()
		for _, want := range []string{"<!doctype html>\n<html lang=\"en\">", "<title>Analytics</title>",
			`<script type="module" src="dashboard.js"></script>`,
			`<zaehlwerk-dashboard api="api/v1" heading="Analytics" locale="en" sync-url></zaehlwerk-dashboard>`,
			"<noscript>This dashboard needs JavaScript.</noscript>", "</html>\n"} {
			if !strings.Contains(html, want) {
				t.Errorf("page lacks %q", want)
			}
		}
		for _, bad := range []string{"<style", "style=", " onclick", "http://", "https://", "theme.css"} {
			if strings.Contains(html, bad) {
				t.Errorf("page contains %q", bad)
			}
		}
		wantStatus(t, "api still needs authorize", h.api("/meta"), 500)

		custom := newHarness(t, db, "product", nil, func(c *Config) {
			c.Dashboard = &Dashboard{Title: `A&B <"Zähler's">`, Locale: "de", Theme: map[string]string{"--zw-b": "1px", "--zw-a": "red"}}
		})
		page := custom.get("/zw/").Body.String()
		for _, want := range []string{`<html lang="de">`, "<title>A&amp;B &lt;&quot;Zähler&#39;s&quot;&gt;</title>",
			`heading="A&amp;B &lt;&quot;Zähler&#39;s&quot;&gt;"`, `locale="de"`, `<link rel="stylesheet" href="theme.css">`,
			"Dieses Dashboard braucht JavaScript."} {
			if !strings.Contains(page, want) {
				t.Errorf("custom page lacks %q", want)
			}
		}
		css := custom.get("/zw/theme.css")
		wantStatus(t, "theme", css, 200)
		wantBody(t, "theme", css, "zaehlwerk-dashboard {\n  --zw-a: red;\n  --zw-b: 1px;\n}\n")
		if css.Header().Get("Content-Type") != "text/css; charset=utf-8" || css.Header().Get("Etag") == "" {
			t.Errorf("theme headers %v", css.Header())
		}
		if inm := custom.do("GET", "/zw/theme.css", "", func(r *http.Request) { r.Header.Set("If-None-Match", css.Header().Get("Etag")) }); inm.Code != 304 || inm.Body.Len() != 0 {
			t.Errorf("theme If-None-Match: %d %q", inm.Code, inm.Body)
		}
		empty := newHarness(t, db, "product", nil, func(c *Config) { c.Dashboard = &Dashboard{Theme: map[string]string{}} })
		wantStatus(t, "empty theme", empty.get("/zw/theme.css"), 404)
		if strings.Contains(empty.get("/zw/").Body.String(), "theme.css") {
			t.Error("an empty theme is linked")
		}
	})
}

func TestDashboardRedirectAndRootBasePath(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, nil)
		w := h.get("/zw")
		wantStatus(t, "redirect", w, 308)
		if w.Header().Get("Location") != "/zw/" || w.Body.Len() != 0 {
			t.Errorf("Location %q", w.Header().Get("Location"))
		}
		w = h.get("/zw?period=7d&q=a%20b+c")
		if w.Header().Get("Location") != "/zw/?period=7d&q=a%20b+c" {
			t.Errorf("Location %q", w.Header().Get("Location"))
		}
		root := newHarness(t, db, "product", allRights, func(c *Config) { c.BasePath = "/" })
		wantStatus(t, "root page", root.get("/"), 200)
		wantStatus(t, "root script", root.get("/dashboard.js"), 200)
		wantStatus(t, "root meta", root.get("/api/v1/meta"), 200)
		wantStatus(t, "no redirect", root.get("/zw"), 404)
		trimmed := newHarness(t, db, "product", allRights, func(c *Config) { c.BasePath = "/analytics/" })
		wantStatus(t, "trimmed", trimmed.get("/analytics/api/v1/meta"), 200)
		wantStatus(t, "default gone", trimmed.get("/zw/api/v1/meta"), 404)
	})
}

func TestDashboardScriptHasAStrongETag(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", nil, nil)
		w := h.get("/zw/dashboard.js")
		wantStatus(t, "script", w, 200)
		bundle, err := bundleBytes()
		if err != nil {
			t.Fatal(err)
		}
		if w.Body.String() != string(bundle) {
			t.Error("the body is not the embedded bundle")
		}
		etag := w.Header().Get("Etag")
		if !regexpETag.MatchString(etag) {
			t.Errorf("etag %q", etag)
		}
		for k, v := range map[string]string{"Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff"} {
			if w.Header().Get(k) != v {
				t.Errorf("%s: %q", k, w.Header().Get(k))
			}
		}
		for _, inm := range []string{etag, "W/" + etag, `"x", ` + etag, "*"} {
			r := h.do("GET", "/zw/dashboard.js", "", func(r *http.Request) { r.Header.Set("If-None-Match", inm) })
			if r.Code != 304 || r.Body.Len() != 0 || r.Header().Get("Etag") != etag || r.Header().Get("Content-Type") != "" {
				t.Errorf("If-None-Match %q: %d %q %v", inm, r.Code, r.Body, r.Header())
			}
		}
		r := h.do("GET", "/zw/dashboard.js", "", func(r *http.Request) { r.Header.Set("If-None-Match", `"other"`) })
		wantStatus(t, "other tag", r, 200)
	})
}

// In a source checkout the generated bundle is not there: the script is
// 500 dashboard_missing, the page still works, and the next request looks
// again.
func TestDashboardWithoutABuiltBundle(t *testing.T) {
	d := newDashboard("/zw", nil)
	reads := 0
	have := false
	d.read = func(string) ([]byte, error) {
		reads++
		if !have {
			return nil, errors.New("missing")
		}
		return []byte("export {};\n"), nil
	}
	serve := func(f dashboardFile) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		d.serve(w, httptest.NewRequest("GET", "/zw/dashboard.js", nil), f)
		return w
	}
	w := serve(fileScript)
	wantStatus(t, "missing", w, 500)
	wantBody(t, "missing", w, `{"error":"dashboard_missing"}`)
	if w.Header().Get("Content-Type") != "application/json; charset=utf-8" || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("headers %v", w.Header())
	}
	wantStatus(t, "page", serve(filePage), 200)
	have = true
	wantStatus(t, "built", serve(fileScript), 200)
	serve(fileScript)
	if reads != 2 {
		t.Errorf("the bundle was read %d times, want once after the failure", reads)
	}
}

var regexpETag = regexp.MustCompile(`^"[A-Za-z0-9_-]{32}"$`)

func bundleBytes() ([]byte, error) { return assets.Read(bundleName) }
