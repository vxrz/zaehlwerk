package zaehlwerk

// The cases of ts/packages/zaehlwerk/src/core/collect.test.ts, plus the
// ones the Go handler adds: the request's own host and scheme for the
// same-origin check, repeated X-Forwarded-For lines, a body read only up
// to the limit.

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestIsRouteTemplate(t *testing.T) {
	for _, r := range []string{"/", "/processes", "/processes/:id", "/processes/:id/runs/:runId", "/files/*", "/settings/", "/v2/report.pdf"} {
		if !IsRouteTemplate(r) {
			t.Errorf("%q is a template", r)
		}
	}
	for why, r := range map[string]string{
		"no leading slash": "processes", "empty": "", "digits": "/processes/4711",
		"a UUID": "/runs/550e8400-e29b-41d4-a716-446655440000", "a UUID without dashes": "/runs/550e8400e29b41d4a716446655440000",
		"16 hex digits": "/t/deadbeefdeadbeef", "an email": "/people/anna@example.com", "a query": "/processes?tab=runs",
		"a fragment": "/processes#top", "percent-encoding": "/people/anna%40example.com", "whitespace": "/a b",
		"a no-break space": "/a b", "a byte order mark": "/a\ufeffb", "a malformed parameter": "/processes/:1d",
		"a {name} parameter": "/processes/{id}", "a splat in the middle": "/a/*/b", "an empty segment": "/a//b",
		"two slashes": "//", "17 segments": strings.Repeat("/a", 17), "201 characters": "/" + strings.Repeat("x", 200),
		"201 UTF-16 units": "/" + strings.Repeat("x", 199) + "\U0001F600", "a non-ASCII letter": "/übersicht",
	} {
		if IsRouteTemplate(r) {
			t.Errorf("%s: %q is no template", why, r)
		}
	}
	if !IsRouteTemplate("/"+strings.Repeat("x", 199)) || !IsRouteTemplate(strings.Repeat("/a", 16)) {
		t.Error("the limits are inclusive")
	}
}

func TestAllowedRoute(t *testing.T) {
	for _, c := range []struct {
		cfg  CollectorConfig
		want bool
	}{
		{CollectorConfig{}, true},
		{CollectorConfig{Routes: []string{"/a"}}, true},
		{CollectorConfig{Routes: []string{}}, false},
		{CollectorConfig{RoutesFunc: func(r string) bool { return r == "/a" }}, true},
		{CollectorConfig{RoutesFunc: func(string) bool { panic("no") }}, false},
	} {
		if got := allowedRoute("/a", &c.cfg); got != c.want {
			t.Errorf("%+v: %v", c.cfg, got)
		}
	}
	if allowedRoute("/b", &CollectorConfig{Routes: []string{"/a"}}) {
		t.Error("/b is not on the list")
	}
}

func TestParseBeacon(t *testing.T) {
	for in, want := range map[string]beacon{
		`{"route":"/a"}`: {route: "/a"},
		`{"route":"/a","referrer":"https://x.example"}`: {route: "/a", referrer: "https://x.example"},
		`{"route":"/a","referrer":null}`:                {route: "/a"},
		` {"referrer":"x","route":"/a"} `:               {route: "/a", referrer: "x"},
		`{"route":"/a","referrer":5,"referrer":"last"}`: {route: "/a", referrer: "last"},
		`{"route":1,"route":"/a"}`:                      {route: "/a"},
		"\ufeff" + `{"route":"/a"}`:                     {route: "/a"},
		"{\"route\":\"/a\xff\"}":                        {route: "/a�"},
		`{"route":"/a","referrer":"ä"}`:                 {route: "/a", referrer: "ä"},
	} {
		got, ok := parseBeacon(decodeUTF8([]byte(in)))
		if !ok || got != want {
			t.Errorf("%q: %+v %v, want %+v", in, got, ok, want)
		}
	}
	for _, bad := range []string{"nope", "", "[]", "null", `"x"`, "5", `{"route":1}`, `{}`, `{"route":"/a","path":"/a/1"}`,
		`{"route":"/a","referrer":5}`, `{"route":"/a","route2":1}`, `{"route":"/a"} x`, `{"route":"/a"}{"route":"/b"}`,
		`{"route":`, `{"route":"/a","at":"2026-11-01T09:00:00Z"}`, `{"route":"/a","route":5}`} {
		if got, ok := parseBeacon(bad); ok {
			t.Errorf("%q parsed as %+v", bad, got)
		}
	}
}

func TestRateLimiterWindows(t *testing.T) {
	l := newRateLimiter(2, 10_000)
	for _, c := range []struct {
		key  string
		at   int64
		want int
	}{{"a", 0, 0}, {"a", 1, 0}, {"a", 2_000, 58}, {"b", 2_000, 0}, {"a", 60_000, 0}, {"a", 60_001, 0}, {"a", 60_002, 60}} {
		if got := l.take(c.key, c.at); got != c.want {
			t.Errorf("take(%s, %d) = %d, want %d", c.key, c.at, got, c.want)
		}
	}
}

func TestRateLimiterKeepsAtMostMaxKeys(t *testing.T) {
	l := newRateLimiter(1, 2)
	for _, c := range []struct {
		key  string
		at   int64
		over bool
	}{{"a", 0, false}, {"a", 1, true}, {"b", 2, false}, {"c", 3, false} /* evicts a */, {"a", 4, false}, {"c", 5, true}} {
		if got := l.take(c.key, c.at) > 0; got != c.over {
			t.Errorf("take(%s, %d) over = %v, want %v", c.key, c.at, got, c.over)
		}
	}
	if len(l.windows) > 2 || l.order.Len() > 2 {
		t.Errorf("%d windows tracked", len(l.windows))
	}
	// A flood of keys stays bounded, and expired windows go.
	big := newRateLimiter(1, 100)
	for i := 0; i < 1000; i++ {
		big.take(strconv.Itoa(i), int64(i))
	}
	if len(big.windows) != 100 {
		t.Errorf("%d windows tracked", len(big.windows))
	}
	big.take("late", 10*collectWindowMS)
	if len(big.windows) != 1 {
		t.Errorf("%d windows left after they expired", len(big.windows))
	}
}

func TestNormalHost(t *testing.T) {
	for _, c := range []struct {
		in, scheme, want string
		ok               bool
	}{
		{"example.com", "https", "example.com", true},
		{"EXAMPLE.com", "https", "example.com", true},
		{"example.com:443", "https", "example.com", true},
		{"example.com:443", "http", "example.com:443", true},
		{"example.com:80", "http", "example.com", true},
		{"example.com:080", "http", "example.com", true},
		{"example.com:8080", "https", "example.com:8080", true},
		{"example.com:", "https", "example.com", true},
		{"[::1]:443", "https", "[::1]", true},
		{"[::1]:8443", "https", "[::1]:8443", true},
		{"[::1]", "http", "[::1]", true},
		{"example.com:65535", "http", "example.com:65535", true},
		{"example.com:65536", "http", "", false},
		{"example.com:８０", "http", "", false},
		{"example.com:+80", "http", "", false},
		{"example.com:-1", "http", "", false},
		{"example.com:0x50", "http", "", false},
		{"example.com: 80", "http", "", false},
		{"example.com:80:80", "http", "", false},
		{"[::1", "http", "", false},
		{"[::1]x", "http", "", false},
		{"", "http", "", false},
		{":80", "http", "", false},
		{"exa mple.com", "http", "", false},
		{"user@example.com", "http", "", false},
		{"example.com/path", "http", "", false},
	} {
		got, ok := normalHost(c.in, c.scheme)
		if got != c.want || ok != c.ok {
			t.Errorf("normalHost(%q, %s) = %q, %v; want %q, %v", c.in, c.scheme, got, ok, c.want, c.ok)
		}
	}
}

func TestOriginOf(t *testing.T) {
	// A request the way a server behind a proxy sees it: the internal host.
	check := func(headers map[string]string, trust bool) (bool, string) {
		r := httptest.NewRequest("POST", "http://app:3000/zw/collect", nil)
		r.Header = http.Header{}
		for k, v := range headers {
			if k == "Host" {
				r.Host = v
				continue
			}
			r.Header.Set(k, v)
		}
		return originOf(r, []string{"https://partner.example"}, ownHosts(r, trust))
	}
	type want struct {
		ok   bool
		cors string
	}
	for name, c := range map[string]struct {
		h     map[string]string
		trust bool
		want  want
	}{
		"the browser's verdict wins":        {map[string]string{"Origin": "https://example.com", "Sec-Fetch-Site": "same-origin"}, false, want{true, ""}},
		"Origin against Host":               {map[string]string{"Origin": "https://example.com", "Host": "example.com"}, false, want{true, ""}},
		"Origin with its default port":      {map[string]string{"Origin": "https://example.com:443", "Host": "example.com"}, false, want{true, ""}},
		"Host with a port the scheme drops": {map[string]string{"Origin": "http://example.com", "Host": "example.com:80"}, false, want{true, ""}},
		"upper case":                        {map[string]string{"Origin": "https://EXAMPLE.com", "Host": "Example.COM"}, false, want{true, ""}},
		"another port":                      {map[string]string{"Origin": "https://example.com:8443", "Host": "example.com"}, false, want{false, ""}},
		"X-Forwarded-Host untrusted":        {map[string]string{"Origin": "https://example.com", "X-Forwarded-Host": "example.com"}, false, want{false, ""}},
		"X-Forwarded-Host trusted":          {map[string]string{"Origin": "https://example.com", "X-Forwarded-Host": "evil.example, example.com"}, true, want{true, ""}},
		"trusted proto https drops :443":    {map[string]string{"Origin": "https://example.com", "Host": "example.com:443", "X-Forwarded-Proto": "https"}, true, want{true, ""}},
		"untrusted proto keeps :443":        {map[string]string{"Origin": "https://example.com", "Host": "example.com:443", "X-Forwarded-Proto": "https"}, false, want{false, ""}},
		"cross-site":                        {map[string]string{"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"}, false, want{false, ""}},
		"same-site, same host":              {map[string]string{"Origin": "https://example.com", "Sec-Fetch-Site": "same-site", "Host": "example.com"}, false, want{false, ""}},
		"allow-listed":                      {map[string]string{"Origin": "https://partner.example", "Sec-Fetch-Site": "cross-site"}, false, want{true, "https://partner.example"}},
		"null origin and a site":            {map[string]string{"Origin": "null", "Sec-Fetch-Site": "cross-site"}, false, want{false, ""}},
		"null origin":                       {map[string]string{"Origin": "null"}, false, want{true, ""}},
		"neither header":                    {map[string]string{}, false, want{true, ""}},
		"a site of none":                    {map[string]string{"Sec-Fetch-Site": "none"}, false, want{true, ""}},
		"not an origin":                     {map[string]string{"Origin": "example.com", "Host": "example.com"}, false, want{false, ""}},
		"empty origin":                      {map[string]string{"Origin": ""}, false, want{false, ""}},
		"no host at all":                    {map[string]string{"Origin": "https://example.com", "Host": ""}, false, want{false, ""}},
	} {
		ok, cors := check(c.h, c.trust)
		if ok != c.want.ok || cors != c.want.cors {
			t.Errorf("%s: %v %q, want %v %q", name, ok, cors, c.want.ok, c.want.cors)
		}
	}
}

func beacon0(body string, mod func(*http.Request)) *http.Request {
	r := httptest.NewRequest("POST", scenarioOrigin+"/zw/collect", strings.NewReader(body))
	r.Header.Set("Content-Type", "text/plain;charset=UTF-8")
	r.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0")
	r.Header.Set("Origin", scenarioOrigin)
	r.RemoteAddr = "198.51.100.7:51234"
	if mod != nil {
		mod(r)
	}
	return r
}

func (h *harness) send(r *http.Request) *httptest.ResponseRecorder {
	h.t.Helper()
	w := httptest.NewRecorder()
	h.z.Handler().ServeHTTP(w, r)
	return w
}

func collectorHarness(t *testing.T, db *testDB, c *CollectorConfig, mod func(*Config)) *harness {
	t.Helper()
	return newHarness(t, db, "product", allRights, func(cfg *Config) {
		cfg.Collector = c
		if mod != nil {
			mod(cfg)
		}
	})
}

func (h *harness) rows(query string) [][]string {
	h.t.Helper()
	rows, err := h.z.store.db.Query(h.t.Context(), query)
	if err != nil {
		h.t.Fatal(err)
	}
	var out [][]string
	for _, r := range rows {
		var line []string
		for _, k := range []string{"a", "b", "c", "d"} {
			if v, ok := r[k]; ok {
				line = append(line, asString(v))
			}
		}
		out = append(out, line)
	}
	return out
}

func (h *harness) metaRejected() string {
	h.t.Helper()
	return decodeRaw(h.t, h.api("/meta"))["collector_rejected"]
}

func TestCollectorIsOffByDefault(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "product", allRights, nil)
		wantStatus(t, "off", h.send(beacon0(`{"route":"/a"}`, nil)), 404)
	})
}

func TestCollectorRecordsAValidBeaconLikeAServerView(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{}, nil)
		w := h.send(beacon0(`{"route":"/processes/:id","referrer":"https://news.example/a?b=1"}`, func(r *http.Request) {
			r.Header.Set("Referer", scenarioOrigin+"/processes/4711?tab=runs")
		}))
		wantStatus(t, "beacon", w, 204)
		if w.Header().Get("Access-Control-Allow-Origin") != "" || w.Header().Get("Cache-Control") != "no-store" ||
			w.Header().Get("Content-Type") != "" || w.Body.Len() != 0 {
			t.Errorf("headers %v body %q", w.Header(), w.Body)
		}
		hd := http.Header{"User-Agent": {"Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Firefox/121.0"}}
		if _, err := h.z.Record(t.Context(), RecordInput{Method: "GET", Route: "/settings", Status: 200, ContentType: "text/html",
			Headers: hd, RemoteAddress: "198.51.100.7"}); err != nil {
			t.Fatal(err)
		}
		rows := h.rows("SELECT name AS a, referrer_host AS b, visitor AS c FROM zw_events ORDER BY id")
		if len(rows) != 2 || rows[0][0] != "/processes/:id" || rows[0][1] != "news.example" || rows[1][0] != "/settings" {
			t.Fatalf("rows %v", rows)
		}
		// The page's own Referer header (a raw URL) is never read.
		if strings.Contains(strings.Join(append(rows[0], rows[1]...), " "), "4711") {
			t.Error("the page's Referer was stored")
		}
		if rows[0][2] != rows[1][2] || rows[0][2] == "" {
			t.Errorf("visitors differ: %q and %q", rows[0][2], rows[1][2])
		}
		if m := decodeRaw(t, h.api("/meta")); m["collector"] != "true" {
			t.Errorf("meta.collector %s", m["collector"])
		}
	})
}

func TestCollectorDropsInvalidAndUnknownRoutesAndCountsThem(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{Routes: []string{"/processes/:id"}}, nil)
		for _, c := range []struct{ body, reason string }{
			{`{"route":"/processes/4711"}`, "invalid_route"},
			{`{"route":"/people/a@b.example"}`, "invalid_route"},
			{`{"route":"/admin"}`, "unknown_route"},
			{`{"route":`, "malformed"},
			{`{"route":"/processes/:id","path":"/processes/1"}`, "malformed"},
			{`{"route":"/processes/:id","at":"2026-11-01T09:00:00Z"}`, "malformed"},
			{``, "malformed"},
		} {
			w := h.send(beacon0(c.body, nil))
			wantStatus(t, c.reason, w, 400)
			wantBody(t, c.reason, w, `{"error":"invalid_beacon","reason":"`+c.reason+`"}`)
			if w.Header().Get("Content-Type") != "application/json; charset=utf-8" || w.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("headers %v", w.Header())
			}
		}
		if rows := h.rows("SELECT name AS a FROM zw_events"); len(rows) != 0 {
			t.Errorf("stored %v", rows)
		}
		if got := h.metaRejected(); got != "7" {
			t.Errorf("collector_rejected %s", got)
		}
	})
}

func TestCollectorSkipsExcludedCatchAllAndBotsWithoutCounting(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{}, func(c *Config) { c.RoutesExclude = []string{"/health"} })
		wantStatus(t, "excluded", h.send(beacon0(`{"route":"/health"}`, nil)), 204)
		wantStatus(t, "catch-all", h.send(beacon0(`{"route":"/*"}`, nil)), 204)
		wantStatus(t, "bot", h.send(beacon0(`{"route":"/a"}`, func(r *http.Request) { r.Header.Set("User-Agent", "Googlebot/2.1") })), 204)
		if rows := h.rows("SELECT name AS a FROM zw_events"); len(rows) != 0 {
			t.Errorf("stored %v", rows)
		}
		if got := h.metaRejected(); got != "0" {
			t.Errorf("collector_rejected %s", got)
		}
	})
}

func TestCollectorSameOriginAndCORS(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{Origins: []string{"https://www.example"}}, nil)
		for name, mod := range map[string]func(*http.Request){
			"another origin": func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
			"cross-site without Origin": func(r *http.Request) {
				r.Header.Del("Origin")
				r.Header.Set("Sec-Fetch-Site", "cross-site")
			},
		} {
			w := h.send(beacon0(`{"route":"/a"}`, mod))
			wantStatus(t, name, w, 403)
			wantBody(t, name, w, `{"error":"forbidden_origin"}`)
			if w.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Errorf("%s: %v", name, w.Header())
			}
		}
		wantStatus(t, "server to server", h.send(beacon0(`{"route":"/a"}`, func(r *http.Request) { r.Header.Del("Origin") })), 204)
		listed := h.send(beacon0(`{"route":"/a"}`, func(r *http.Request) { r.Header.Set("Origin", "https://www.example") }))
		wantStatus(t, "listed", listed, 204)
		if listed.Header().Get("Access-Control-Allow-Origin") != "https://www.example" || listed.Header().Get("Vary") != "origin" {
			t.Errorf("listed: %v", listed.Header())
		}
		preflight := func(origin string) *httptest.ResponseRecorder {
			return h.send(beacon0("", func(r *http.Request) {
				r.Method = "OPTIONS"
				r.Header.Set("Origin", origin)
			}))
		}
		pre := preflight("https://www.example")
		wantStatus(t, "preflight", pre, 204)
		for k, v := range map[string]string{"Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type",
			"Access-Control-Max-Age": "86400", "Access-Control-Allow-Origin": "https://www.example"} {
			if pre.Header().Get(k) != v {
				t.Errorf("%s: %q", k, pre.Header().Get(k))
			}
		}
		wantStatus(t, "bad preflight", preflight("https://evil.example"), 403)
		// The page's own origin gets no CORS answer to a preflight.
		wantStatus(t, "own preflight", preflight(scenarioOrigin), 403)
	})
}

func TestCollectorNeverPutsInputIntoAHeader(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		evil := "https://a.example\r\nSet-Cookie: x=1"
		h := collectorHarness(t, db, &CollectorConfig{Origins: []string{evil}}, nil)
		w := h.send(beacon0(`{"route":"/a"}`, func(r *http.Request) { r.Header.Set("Origin", evil) }))
		for k, v := range w.Header() {
			for _, s := range v {
				if strings.ContainsAny(s, "\r\n") {
					t.Errorf("header %s: %q", k, s)
				}
			}
		}
		if w.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Error("an origin with a line break was reflected")
		}
	})
}

func TestCollectorAnswers405And415And413(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{BodyLimit: 64}, nil)
		get := h.send(beacon0("", func(r *http.Request) { r.Method = "GET" }))
		wantStatus(t, "GET", get, 405)
		if get.Header().Get("Allow") != "POST" {
			t.Errorf("Allow %q", get.Header().Get("Allow"))
		}
		withCORS := collectorHarness(t, db, &CollectorConfig{Origins: []string{"https://www.example"}}, nil)
		if got := withCORS.send(beacon0("", func(r *http.Request) { r.Method = "PUT" })).Header().Get("Allow"); got != "POST, OPTIONS" {
			t.Errorf("Allow %q", got)
		}
		typed := func(ct string) func(*http.Request) {
			return func(r *http.Request) { r.Header.Set("Content-Type", ct) }
		}
		for ct, want := range map[string]int{
			"application/x-www-form-urlencoded": 415, "application/json": 204, "Application/JSON; charset=utf-8": 204,
			"text/plain": 204, "TEXT/PLAIN ;charset=utf-8": 204, "text/plain-x": 415, "text/html": 415, " text/plain": 415, "": 415,
			"text/plain, text/plain": 415,
		} {
			wantStatus(t, "type "+ct, h.send(beacon0(`{"route":"/a"}`, typed(ct))), want)
		}
		wantStatus(t, "too big", h.send(beacon0(`{"route":"/`+strings.Repeat("a", 80)+`"}`, nil)), 413)
		wantBody(t, "too big", h.send(beacon0(`{"route":"/`+strings.Repeat("a", 80)+`"}`, nil)), `{"error":"payload_too_large"}`)
		wantStatus(t, "at the limit", h.send(beacon0(`{"route":"/`+strings.Repeat("x", 64-len(`{"route":"/"}`))+`"}`, nil)), 204)
	})
}

// A body without a Content-Length is read only up to the limit, and a
// length over the limit is refused without reading anything.
func TestCollectorStopsReadingAtTheLimit(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{BodyLimit: 200}, nil)
		read := 0
		endless := readerFunc(func(p []byte) (int, error) {
			read += len(p)
			if read > 1<<20 {
				return 0, io.EOF
			}
			return len(p), nil
		})
		r := beacon0("", func(r *http.Request) {
			r.Body = io.NopCloser(endless)
			r.ContentLength = -1
		})
		wantStatus(t, "stream", h.send(r), 413)
		if read > 4096 {
			t.Errorf("read %d bytes of a body limited to 200", read)
		}
		lied := beacon0("", func(r *http.Request) {
			r.Body = io.NopCloser(readerFunc(func([]byte) (int, error) { t.Error("the body was read"); return 0, io.EOF }))
			r.ContentLength = 300
		})
		wantStatus(t, "length", h.send(lied), 413)
	})
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

func TestCollectorRateLimitsPerClientAddress(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{RateLimit: 2}, nil)
		for i := 0; i < 2; i++ {
			wantStatus(t, "within", h.send(beacon0(`{"route":"/a"}`, nil)), 204)
		}
		third := h.send(beacon0(`{"route":"/a"}`, nil))
		wantStatus(t, "third", third, 429)
		wantBody(t, "third", third, `{"error":"rate_limited"}`)
		if third.Header().Get("Retry-After") != "60" {
			t.Errorf("Retry-After %q", third.Header().Get("Retry-After"))
		}
		h.clock.Add(30_000)
		if got := h.send(beacon0(`{"route":"/a"}`, nil)).Header().Get("Retry-After"); got != "30" {
			t.Errorf("Retry-After %q after 30 s", got)
		}
		wantStatus(t, "other address", h.send(beacon0(`{"route":"/a"}`, func(r *http.Request) { r.RemoteAddr = "198.51.100.8:1" })), 204)
		h.clock.Add(30_000)
		wantStatus(t, "next window", h.send(beacon0(`{"route":"/a"}`, nil)), 204)
	})
}

func TestCollectorRateLimitKeys(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		keyOf := func(r any) string { return r.(*http.Request).Header.Get("X-Sess") }
		session := func(id string, ip string) *http.Request {
			return beacon0(`{"route":"/a"}`, func(r *http.Request) {
				if id != "" {
					r.Header.Set("X-Sess", id)
				}
				if ip != "" {
					r.RemoteAddr = ip + ":1"
				}
			})
		}
		status := func(h *harness, id string, ip string) int { return h.send(session(id, ip)).Code }
		seq := func(h *harness, want []int, ids ...string) {
			t.Helper()
			for i, id := range ids {
				if got := status(h, id, ""); got != want[i] {
					t.Errorf("request %d (%q): %d, want %d", i, id, got, want[i])
				}
			}
		}
		t.Run("separate buckets behind one address", func(t *testing.T) {
			seq(collectorHarness(t, db, &CollectorConfig{RateLimit: 2, RateLimitKey: keyOf}, nil), []int{204, 204, 429, 204}, "k1", "k1", "k1", "k2")
		})
		t.Run("the address is bounded by ten times the limit", func(t *testing.T) {
			h := collectorHarness(t, db, &CollectorConfig{RateLimit: 1, RateLimitKey: keyOf}, nil)
			for i := 0; i < 10; i++ {
				if got := status(h, "k"+strconv.Itoa(i), ""); got != 204 {
					t.Fatalf("key %d: %d", i, got)
				}
			}
			if got := status(h, "k10", ""); got != 429 {
				t.Errorf("a fresh key past the ceiling: %d", got)
			}
			if got := status(h, "k11", "198.51.100.8"); got != 204 {
				t.Errorf("another address: %d", got)
			}
		})
		t.Run("key refusals do not count against the ceiling", func(t *testing.T) {
			h := collectorHarness(t, db, &CollectorConfig{RateLimit: 1, RateLimitPerAddress: 3, RateLimitKey: keyOf}, nil)
			if got := status(h, "a", ""); got != 204 {
				t.Fatal(got)
			}
			for i := 0; i < 20; i++ {
				if got := status(h, "a", ""); got != 429 {
					t.Fatalf("repeat %d: %d", i, got)
				}
			}
			seq(h, []int{204, 204, 429}, "b", "c", "d")
		})
		t.Run("both refusals carry Retry-After", func(t *testing.T) {
			h := collectorHarness(t, db, &CollectorConfig{RateLimit: 1, RateLimitPerAddress: 2, RateLimitKey: keyOf}, nil)
			status(h, "a", "")
			byKey := h.send(session("a", ""))
			status(h, "b", "")
			byCeiling := h.send(session("c", ""))
			for name, w := range map[string]*httptest.ResponseRecorder{"key": byKey, "ceiling": byCeiling} {
				if w.Code != 429 || w.Header().Get("Retry-After") != "60" {
					t.Errorf("%s: %d %q", name, w.Code, w.Header().Get("Retry-After"))
				}
			}
		})
		t.Run("RateLimitPerAddress is the ceiling", func(t *testing.T) {
			seq(collectorHarness(t, db, &CollectorConfig{RateLimit: 5, RateLimitPerAddress: 2, RateLimitKey: keyOf}, nil), []int{204, 204, 429}, "a", "b", "c")
		})
		t.Run("no key counts in the address bucket", func(t *testing.T) {
			seq(collectorHarness(t, db, &CollectorConfig{RateLimit: 2, RateLimitKey: keyOf}, nil), []int{204, 204, 429}, "", "", "")
		})
		t.Run("a key over 256 characters is no key", func(t *testing.T) {
			seq(collectorHarness(t, db, &CollectorConfig{RateLimit: 1, RateLimitKey: keyOf}, nil), []int{204, 204, 204, 429},
				strings.Repeat("a", 256), strings.Repeat("b", 256), strings.Repeat("c", 257), strings.Repeat("d", 257))
		})
		t.Run("a panicking callback falls back to the address", func(t *testing.T) {
			h := collectorHarness(t, db, &CollectorConfig{RateLimit: 1, RateLimitKey: func(any) string { panic("session store down") }}, nil)
			seq(h, []int{204, 429}, "k1", "k2")
		})
		t.Run("the key is never stored", func(t *testing.T) {
			secret := "sess-7f3a9c-secret"
			h := collectorHarness(t, db, &CollectorConfig{RateLimitKey: keyOf}, nil)
			if got := status(h, secret, ""); got != 204 {
				t.Fatal(got)
			}
			for _, table := range []string{"events", "meta", "salt", "access_log", "rollup_day", "rollup_hour"} {
				for _, row := range h.rows("SELECT * FROM zw_" + table) {
					if strings.Contains(strings.ToLower(strings.Join(row, " ")), secret) {
						t.Errorf("%s holds the key", table)
					}
				}
			}
		})
	})
}

// Repeated X-Forwarded-For lines are one list, the client the one the
// proxies put last, and only behind TrustProxy.
func TestCollectorMergesForwardedForLines(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		lines := func(first, second string) func(*http.Request) {
			return func(r *http.Request) {
				r.Header.Add("X-Forwarded-For", first)
				r.Header.Add("X-Forwarded-For", second)
			}
		}
		trusted := collectorHarness(t, db, &CollectorConfig{RateLimit: 1}, func(c *Config) { c.TrustProxy = &TrustProxy{Hops: 1} })
		wantStatus(t, "first", trusted.send(beacon0(`{"route":"/a"}`, lines("203.0.113.1", "203.0.113.9"))), 204)
		// The same client behind the second line, with another first line.
		wantStatus(t, "same client", trusted.send(beacon0(`{"route":"/a"}`, lines("203.0.113.2", "203.0.113.9"))), 429)
		wantStatus(t, "another client", trusted.send(beacon0(`{"route":"/a"}`, lines("203.0.113.2", "203.0.113.10"))), 204)
		// Untrusted: the header is ignored, every client is the proxy.
		plain := collectorHarness(t, db, &CollectorConfig{RateLimit: 1}, nil)
		wantStatus(t, "untrusted first", plain.send(beacon0(`{"route":"/a"}`, lines("203.0.113.1", "203.0.113.9"))), 204)
		wantStatus(t, "untrusted second", plain.send(beacon0(`{"route":"/a"}`, lines("203.0.113.2", "203.0.113.10"))), 429)
	})
}

func TestCollectorIsPublic(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := collectorHarness(t, db, &CollectorConfig{}, func(c *Config) {
			c.Authorize = func(*http.Request, Action) bool { t.Error("authorize was asked"); return false }
		})
		wantStatus(t, "beacon", h.send(beacon0(`{"route":"/a"}`, nil)), 204)
	})
}

func TestCollectorAnswers500AndWarnsWhenRecordingFails(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		h := newHarness(t, db, "workforce", allRights, func(c *Config) {
			c.Collector = &CollectorConfig{Routes: []string{"/a"}}
			c.Identify = func(any) string { panic(errors.New("session store down")) }
		})
		w := h.send(beacon0(`{"route":"/a"}`, nil))
		wantStatus(t, "failing identify", w, 500)
		wantBody(t, "failing identify", w, `{"error":"internal"}`)
		h.mu.Lock()
		defer h.mu.Unlock()
		if len(h.warns) != 1 || h.warns[0].Code != "record_failed" || h.warns[0].Err == nil ||
			!strings.Contains(h.warns[0].Message, "session store down") {
			t.Errorf("warnings %+v", h.warns)
		}
	})
}
