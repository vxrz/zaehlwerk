package zaehlwerk

// The net/http adapter (nethttp.go): route templates, the mount, track()
// finding its request, and the response writer. The requests run on both
// backends where they write rows.

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestRouteFromPattern(t *testing.T) {
	cases := map[string]string{
		"":                         "",
		"example.test":             "",
		"GET /orders/{id}":         "/orders/:id",
		"/orders/{id}/runs/{run}":  "/orders/:id/runs/:run",
		"POST   /orders":           "/orders",
		"example.test/orders/{id}": "/orders/:id",
		"GET example.test/{$}":     "/",
		"/{$}":                     "/",
		"/api/{v}/{$}":             "/api/:v/",
		"/files/{path...}":         "/files/*",
		"/files/":                  "/files/*",
		"/orders/{id}/":            "/orders/:id/*",
		"/":                        "/*",
		"/{name}":                  "/:name",
		"/files/*":                 "/files/*",
		"GET /a/b/c":               "/a/b/c",
	}
	for in, want := range cases {
		if got := RouteFromPattern(in); got != want {
			t.Errorf("RouteFromPattern(%q) = %q, want %q", in, got, want)
		}
	}
}

// A ServeMux "/a/{$}" matches only "/a/": the template keeps the slash,
// and the collector's route rule (spec "Collector") accepts it.
func TestRouteFromPatternKeepsTheTrailingSlashOfDollar(t *testing.T) {
	got := RouteFromPattern("/a/{$}")
	if got != "/a/" || !IsRouteTemplate(got) {
		t.Fatalf("got %q (template: %v)", got, IsRouteTemplate(got))
	}
}

// chi patterns as RoutePattern() writes them, as literals: the module
// does not depend on chi.
func TestRouteFromChi(t *testing.T) {
	cases := map[string]string{
		"":                        "",
		"/":                       "/",
		"/orders":                 "/orders",
		"/files/":                 "/files/",
		"/orders/{id}":            "/orders/:id",
		"/orders/{id}/runs/{run}": "/orders/:id/runs/:run",
		"/api/runs/{n:[0-9]+}":    "/api/runs/:n",
		"/x/{rest:[a-z/]+}/end":   "/x/:rest/end",
		"/x/{id:[0-9]{3}}/y":      "/x/:id/y",
		"/files/*":                "/files/*",
		"/*":                      "/*",
		"/api/orders/{id}/*":      "/api/orders/:id/*",
		"/x/{ id : [0-9]+ }":      "/x/:id",
	}
	for in, want := range cases {
		got := RouteFromChi(in)
		if got != want {
			t.Errorf("RouteFromChi(%q) = %q, want %q", in, got, want)
		}
		if got != "" && got != "/*" && !IsRouteTemplate(got) {
			t.Errorf("%q is no route template", got)
		}
	}
}

func TestMiddlewareRecordsAChiHomePage(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	z := newZ(t, db, Config{Profile: "product", App: "x", Jobs: "manual"})
	app := z.Middleware(WithRoute(func(*http.Request) string { return RouteFromChi("/") }))(
		http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
		}))
	req := httptest.NewRequest("GET", "/", nil)
	req.RemoteAddr = "203.0.113.7:1"
	app.ServeHTTP(httptest.NewRecorder(), req)
	if got := views(t, db); !equalStrings(got, []string{"/"}) {
		t.Fatalf("views %v", got)
	}
}

// adapterApp is a ServeMux behind the middleware, with an instance that
// keeps its warnings and identifies the user from a header.
type adapterApp struct {
	z          *Zaehlwerk
	db         *testDB
	app        http.Handler
	mu         sync.Mutex
	warned     []Warning
	identified []any
}

func newAdapterApp(t *testing.T, db *testDB, mod func(*Config), opts ...MiddlewareOption) *adapterApp {
	t.Helper()
	a := &adapterApp{db: db}
	cfg := Config{
		Profile: "product", App: "steward", Jobs: "manual",
		Events:    []string{"order.viewed"},
		Authorize: func(*http.Request, Action) bool { return true },
		Identify: func(r any) string {
			a.mu.Lock()
			a.identified = append(a.identified, r)
			a.mu.Unlock()
			return r.(*http.Request).Header.Get("X-User")
		},
		OnWarning: func(w Warning) {
			a.mu.Lock()
			a.warned = append(a.warned, w)
			a.mu.Unlock()
		},
	}
	if mod != nil {
		mod(&cfg)
	}
	a.z = newZ(t, db, cfg)
	mux := http.NewServeMux()
	html := func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, "<p>ok</p>")
	}
	mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := a.z.Track(r.Context(), "order.viewed", nil); err != nil {
			t.Errorf("Track: %v", err)
		}
		html(w, r)
	})
	mux.HandleFunc("GET /files/{path...}", html)
	mux.HandleFunc("GET /{$}", html)
	mux.HandleFunc("GET /sniffed", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "<!DOCTYPE html><html><body>hi</body></html>") // no Content-Type
	})
	mux.HandleFunc("GET /empty", func(http.ResponseWriter, *http.Request) {})
	mux.HandleFunc("GET /gone", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		w.WriteHeader(http.StatusNotFound)
	})
	mux.HandleFunc("POST /orders/{id}", html)
	a.app = a.z.Middleware(opts...)(mux)
	return a
}

func (a *adapterApp) do(method, target string, hdr ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, nil)
	req.RemoteAddr = "203.0.113.7:4711"
	req.Header.Set("User-Agent", "Mozilla/5.0 (X11; Linux x86_64)")
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	a.app.ServeHTTP(rec, req)
	return rec
}

func (a *adapterApp) get(target string, hdr ...string) *httptest.ResponseRecorder {
	return a.do("GET", target, hdr...)
}

// views is the name of every stored view, in order.
func views(t *testing.T, db *testDB) []string {
	t.Helper()
	var out []string
	for _, r := range rowsOf(t, db, "SELECT name FROM zw_events WHERE kind = 'view' ORDER BY id") {
		out = append(out, fmt.Sprint(r["name"]))
	}
	return out
}

func (a *adapterApp) warnings() []Warning {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]Warning(nil), a.warned...)
}

func equalStrings(a, b []string) bool {
	return strings.Join(a, "\n") == strings.Join(b, "\n")
}

func TestMiddlewareRecordsTheRouteTemplate(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		a := newAdapterApp(t, db, nil)
		for _, target := range []string{"/orders/4711", "/orders/4712?x=1", "/files/a/b/c.txt", "/", "/sniffed"} {
			if rec := a.get(target); rec.Code != 200 {
				t.Fatalf("%s: %d", target, rec.Code)
			}
		}
		// Not views: no route, no content, an error, a method other than GET.
		a.get("/nothing/here")
		a.get("/empty")
		a.get("/gone")
		a.do("POST", "/orders/9")
		want := []string{"/orders/:id", "/orders/:id", "/files/*", "/", "/sniffed"}
		if got := views(t, db); !equalStrings(got, want) {
			t.Fatalf("views %v, want %v", got, want)
		}
		if w := a.warnings(); len(w) != 0 {
			t.Fatalf("warnings: %+v", w)
		}
	})
}

func TestMiddlewareTrackFindsItsRequest(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		a := newAdapterApp(t, db, func(c *Config) { c.Profile = "workforce" })
		a.get("/orders/1", "X-User", "u-1")
		a.get("/orders/1", "X-User", "u-1")
		a.get("/orders/1", "X-User", "u-2")
		rows := rowsOf(t, db, "SELECT visitor FROM zw_events WHERE kind = 'event'")
		if len(rows) != 3 {
			t.Fatalf("events: %v", rows)
		}
		seen := map[any]int{}
		for _, r := range rows {
			if r["visitor"] == nil || r["visitor"] == "" {
				t.Fatalf("an event without a visitor: %v", rows)
			}
			seen[r["visitor"]]++
		}
		if len(seen) != 2 {
			t.Fatalf("two users should give two visitors: %v", seen)
		}
		// Identify gets the *http.Request the host's handler saw.
		if len(a.identified) == 0 {
			t.Fatal("Identify was not called")
		}
		for _, r := range a.identified {
			if _, ok := r.(*http.Request); !ok {
				t.Fatalf("Identify got %T", r)
			}
		}
	})
}

func TestMiddlewareRouteSources(t *testing.T) {
	t.Run("WithRoute", func(t *testing.T) {
		db := openSQLite(t)
		t.Cleanup(db.Close)
		a := newAdapterApp(t, db, nil, WithRoute(func(*http.Request) string {
			return RouteFromChi("/chi/{id:[0-9]+}/*")
		}))
		a.get("/orders/5")
		if got := views(t, db); !equalStrings(got, []string{"/chi/:id/*"}) {
			t.Fatalf("views %v", got)
		}
	})
	t.Run("SetRoute wins", func(t *testing.T) {
		db := openSQLite(t)
		t.Cleanup(db.Close)
		z := newZ(t, db, Config{Profile: "product", App: "x", Jobs: "manual"})
		app := z.Middleware(WithRoute(func(*http.Request) string { return "/from-option" }))(
			http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				SetRoute(r.Context(), "/echo/:id")
				w.Header().Set("Content-Type", "text/html")
			}))
		req := httptest.NewRequest("GET", "/echo/7", nil)
		req.RemoteAddr = "203.0.113.7:1"
		app.ServeHTTP(httptest.NewRecorder(), req)
		if got := views(t, db); !equalStrings(got, []string{"/echo/:id"}) {
			t.Fatalf("views %v", got)
		}
	})
	t.Run("SetRoute outside the middleware does nothing", func(t *testing.T) {
		SetRoute(context.Background(), "/x") // must not panic
	})
}

func TestMiddlewareMountsTheHandlerExactly(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	a := newAdapterApp(t, db, nil)
	if rec := a.get("/zw/api/v1/meta"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"profile"`) {
		t.Fatalf("meta: %d %s", rec.Code, rec.Body.String())
	}
	if rec := a.get("/zw/"); rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("the dashboard page: %d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	if rec := a.get("/zw"); rec.Code < 300 || rec.Code > 399 {
		t.Fatalf("/zw: %d", rec.Code)
	}
	// Under the mount nothing is cleaned: the handler answers 404 itself.
	// (A ServeMux answers with a redirect for the first three.)
	for _, target := range []string{"/zw//api/v1/meta", "/zw/./api/v1/meta", "/zw/x/../api/v1/meta", "/zw/api/v1/meta/", "/zw/api%2Fv1/meta"} {
		rec := a.get(target)
		if rec.Code != 404 || !strings.Contains(rec.Body.String(), "not_found") {
			t.Errorf("%s: %d %s", target, rec.Code, rec.Body.String())
		}
	}
	// A path that only starts like the base path is the host's.
	if rec := a.get("/zwx/api/v1/meta"); rec.Code != 404 || strings.Contains(rec.Body.String(), "not_found") {
		t.Errorf("/zwx: %d %s", rec.Code, rec.Body.String())
	}
	// The mounted requests are never recorded as views.
	if n := len(rowsOf(t, db, "SELECT * FROM zw_events")); n != 0 {
		t.Fatalf("%d rows", n)
	}
	// ServeMux, for comparison, redirects before any handler sees "//".
	mux := http.NewServeMux()
	mux.Handle("/zw/", a.z.Handler())
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("GET", "/zw//api/v1/meta", nil))
	if rec.Code != http.StatusMovedPermanently && rec.Code != http.StatusTemporaryRedirect {
		t.Fatalf("ServeMux: %d", rec.Code)
	}
}

func TestMiddlewareBasePathRootServesOnlyItsOwnPaths(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	a := newAdapterApp(t, db, func(c *Config) { c.BasePath = "/" })
	if rec := a.get("/api/v1/meta"); rec.Code != 200 {
		t.Fatalf("meta: %d", rec.Code)
	}
	if rec := a.get("/orders/1"); rec.Code != 200 || rec.Body.String() != "<p>ok</p>" {
		t.Fatalf("the host's page: %d %q", rec.Code, rec.Body.String())
	}
	if rec := a.get("/nothing"); strings.Contains(rec.Body.String(), "not_found") {
		t.Fatalf("the handler answered a path of the host: %s", rec.Body.String())
	}
}

func TestMiddlewareRecordFailureNeverFailsTheResponse(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	a := newAdapterApp(t, db, nil)
	if _, err := db.DB.Exec("DROP TABLE zw_events"); err != nil {
		t.Fatal(err)
	}
	rec := a.get("/files/x")
	if rec.Code != 200 || rec.Body.String() != "<p>ok</p>" {
		t.Fatalf("response: %d %q", rec.Code, rec.Body.String())
	}
	var failed []Warning
	for _, w := range a.warnings() {
		if w.Code == "record_failed" {
			failed = append(failed, w)
		}
	}
	if len(failed) != 1 || failed[0].Err == nil {
		t.Fatalf("warnings: %+v", a.warnings())
	}
}

func TestMiddlewareAfterCloseIsSilent(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	a := newAdapterApp(t, db, nil)
	a.z.Close()
	if rec := a.get("/files/x"); rec.Code != 200 {
		t.Fatalf("%d", rec.Code)
	}
	if w := a.warnings(); len(w) != 0 {
		t.Fatalf("warnings: %+v", w)
	}
}

func TestMiddlewareSkipsARequestTheHostPanickedOn(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	z := newZ(t, db, Config{Profile: "product", App: "x", Jobs: "manual"})
	app := z.Middleware()(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		SetRoute(r.Context(), "/boom")
		w.Header().Set("Content-Type", "text/html")
		panic("host bug")
	}))
	func() {
		defer func() {
			if recover() == nil {
				t.Error("the panic was swallowed")
			}
		}()
		req := httptest.NewRequest("GET", "/boom", nil)
		req.RemoteAddr = "203.0.113.7:1"
		app.ServeHTTP(httptest.NewRecorder(), req)
	}()
	if n := len(rowsOf(t, db, "SELECT * FROM zw_events")); n != 0 {
		t.Fatalf("%d rows", n)
	}
}

func TestStatusWriterKeepsTheResponseFeatures(t *testing.T) {
	db := openSQLite(t)
	t.Cleanup(db.Close)
	z := newZ(t, db, Config{Profile: "product", App: "x", Jobs: "manual"})
	var flushed, controlled atomic.Bool
	srv := httptest.NewServer(z.Middleware()(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/hijack" {
			hj, ok := w.(http.Hijacker)
			if !ok {
				t.Error("no http.Hijacker")
				return
			}
			conn, rw, err := hj.Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer conn.Close()
			_, _ = rw.WriteString("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
			_ = rw.Flush()
			return
		}
		f, ok := w.(http.Flusher)
		if !ok {
			t.Error("no http.Flusher")
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusAccepted)
		f.Flush()
		flushed.Store(true)
		controlled.Store(http.NewResponseController(w).Flush() == nil)
	})))
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/stream")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted || !flushed.Load() || !controlled.Load() {
		t.Fatalf("status %d flushed %v controlled %v", resp.StatusCode, flushed.Load(), controlled.Load())
	}
	conn, err := net.Dial("tcp", strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprint(conn, "GET /hijack HTTP/1.1\r\nHost: x.example\r\n\r\n")
	line, _ := bufio.NewReader(conn).ReadString('\n')
	if !strings.HasPrefix(line, "HTTP/1.1 200") {
		t.Fatalf("hijacked answer: %q", line)
	}
}
