package zaehlwerk

// Replays the requests of testdata/http_parity.json, which the TypeScript
// SDK answered (testdata/regen-http-parity.sh), through Handler on both
// backends and compares status, headers and body: the error paths, the
// CSV, the collector, the dashboard.

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/vxrz/zaehlwerk/go/internal/assets"
)

//go:embed testdata/http_parity.json
var httpParityJSON []byte

type httpParityFile struct {
	Now    int64               `json:"now"`
	Events [][]any             `json:"events"`
	RH     [][][2]string       `json:"rh"`
	AH     []map[string]string `json:"ah"`
	Cases  []httpParityCase    `json:"cases"`
}

type httpParityCase struct {
	Label         string `json:"label"`
	Profile       string `json:"profile"`
	K             int    `json:"k"`
	MaxPeriodDays int    `json:"max_period_days"`
	BasePath      string `json:"base_path"`
	AccessLog     *bool  `json:"access_log"`
	Collector     *struct {
		Routes    []string `json:"routes"`
		Origins   []string `json:"origins"`
		BodyLimit int      `json:"bodyLimit"`
		RateLimit int      `json:"rateLimit"`
	} `json:"collector"`
	TrustProxy int `json:"trust_proxy"`
	Dashboard  *struct {
		Title  string            `json:"title"`
		Locale string            `json:"locale"`
		Theme  map[string]string `json:"theme"`
	} `json:"dashboard"`
	Props    map[string][]string `json:"props"`
	Events   []string            `json:"events"`
	Identify bool                `json:"identify"`
	Requests []struct {
		M     string  `json:"m"`
		P     string  `json:"p"`
		H     *int    `json:"h"`
		B     *string `json:"b"`
		IP    string  `json:"ip"`
		A     string  `json:"a"`
		Close bool    `json:"close"`
	} `json:"requests"`
	Answers []struct {
		S int             `json:"s"`
		H int             `json:"h"`
		B json.RawMessage `json:"b"`
	} `json:"answers"`
}

func optStr(v any) *string {
	if s, ok := v.(string); ok {
		return &s
	}
	return nil
}

func TestHTTPMatchesTypeScript(t *testing.T) {
	var f httpParityFile
	if err := json.Unmarshal(httpParityJSON, &f); err != nil {
		t.Fatal(err)
	}
	bundle, err := assets.Read("zaehlwerk-dashboard.js")
	if err != nil {
		t.Skipf("no dashboard bundle (scripts/sdk-assets.sh): %v", err)
	}
	sum := sha256.Sum256(bundle)
	etag := `"` + base64.RawURLEncoding.EncodeToString(sum[:])[:32] + `"`

	for _, c := range f.Cases {
		t.Run(c.Label, func(t *testing.T) {
			eachBackend(t, func(t *testing.T, db *testDB) {
				cfg := Config{
					Profile: c.Profile, K: c.K, MaxPeriodDays: c.MaxPeriodDays, BasePath: c.BasePath,
					AccessLog: c.AccessLog, Props: c.Props, Events: c.Events,
					OnWarning: func(Warning) {},
					Authorize: func(r *http.Request, a Action) bool {
						rights := r.Header.Get("X-Rights")
						if rights == "boom" {
							panic("secret detail")
						}
						for _, x := range strings.Split(rights, ",") {
							if x == string(a) {
								return true
							}
						}
						return false
					},
				}
				if c.Collector != nil {
					cfg.Collector = &CollectorConfig{Routes: c.Collector.Routes, Origins: c.Collector.Origins,
						BodyLimit: c.Collector.BodyLimit, RateLimit: c.Collector.RateLimit}
				}
				if c.TrustProxy > 0 {
					cfg.TrustProxy = &TrustProxy{Hops: c.TrustProxy}
				}
				if c.Dashboard != nil {
					cfg.Dashboard = &Dashboard{Title: c.Dashboard.Title, Locale: c.Dashboard.Locale, Theme: c.Dashboard.Theme}
				}
				if c.Identify {
					cfg.Identify = func(request any) string { return request.(*http.Request).Header.Get("X-User") }
				}
				z := newManual(t, db, cfg, func() int64 { return f.Now })
				defer z.Close()
				ctx := context.Background()
				for _, e := range f.Events {
					row := EventRow{TS: int64(e[0].(float64)), App: "steward", Kind: e[1].(string), Name: e[2].(string),
						Visitor: optStr(e[4]), ReferrerHost: optStr(e[5]), Country: optStr(e[6]), Device: e[7].(string)}
					if p := optStr(e[3]); p != nil {
						row.Props = *p
					}
					if err := z.store.InsertEvent(ctx, row); err != nil {
						t.Fatal(err)
					}
				}
				if _, err := z.RunJobs(ctx); err != nil {
					t.Fatal(err)
				}
				h := z.Handler()
				n := 0
				for i, rq := range c.Requests {
					if rq.Close {
						z.Close()
						continue
					}
					want := c.Answers[n]
					n++
					method := rq.M
					if method == "" {
						method = "GET"
					}
					body := ""
					if rq.B != nil {
						body = *rq.B
					}
					// A client never sends a fragment, and WHATWG parsing percent-encodes a space.
					r := httptest.NewRequest(method, "https://app.example"+strings.ReplaceAll(strings.SplitN(rq.P, "#", 2)[0], " ", "%20"), strings.NewReader(body))
					if rq.IP != "" {
						r.RemoteAddr = net.JoinHostPort(rq.IP, "40000")
					}
					if rq.H != nil {
						for _, kv := range f.RH[*rq.H] {
							r.Header.Add(kv[0], strings.ReplaceAll(kv[1], "<etag>", etag))
						}
					}
					if rq.A != "" {
						r = r.WithContext(WithActor(r.Context(), rq.A))
					}
					w := httptest.NewRecorder()
					h.ServeHTTP(w, r)
					res := w.Result()
					label := method + " " + rq.P
					if res.StatusCode != want.S {
						t.Errorf("#%d %s: status %d, TypeScript %d (body %.200s)", i, label, res.StatusCode, want.S, w.Body)
						continue
					}
					got := map[string]string{}
					for k, v := range res.Header {
						got[strings.ToLower(k)] = strings.Join(v, ", ")
					}
					if got["etag"] == etag {
						got["etag"] = "<etag>"
					}
					wantH := f.AH[want.H]
					for k, v := range wantH {
						if got[k] != v {
							t.Errorf("#%d %s: header %s = %q, TypeScript %q", i, label, k, got[k], v)
						}
					}
					for k, v := range got {
						if _, ok := wantH[k]; !ok {
							t.Errorf("#%d %s: extra header %s = %q", i, label, k, v)
						}
					}
					var s string
					if json.Unmarshal(want.B, &s) == nil {
						text := w.Body.String()
						if s == "<bundle>" {
							if text != string(bundle) {
								t.Errorf("#%d %s: body is not the bundle", i, label)
							}
						} else if text != s {
							t.Errorf("#%d %s: body %q, TypeScript %q", i, label, text, s)
						}
						continue
					}
					var d struct {
						N int    `json:"n"`
						X string `json:"x"`
					}
					if err := json.Unmarshal(want.B, &d); err != nil {
						t.Fatal(err)
					}
					sh := sha256.Sum256(w.Body.Bytes())
					if w.Body.Len() != d.N || hex.EncodeToString(sh[:]) != d.X {
						t.Errorf("#%d %s: body of %d bytes differs from TypeScript's %d bytes:\n%.600s", i, label, w.Body.Len(), d.N, w.Body)
					}
				}
			})
		})
	}
}
