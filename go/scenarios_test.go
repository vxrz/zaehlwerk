package zaehlwerk

// Runs every file in spec/scenarios once per profile in its `profiles`
// list, on SQLite and, when ZW_TEST_PG_URL is set, on PostgreSQL (decision
// 0010). The format is spec/scenarios/README.md.
//
// This runner does every kind of step: view, track, collect, configure,
// run, query, scan and expect (tables, warnings, meta). collect and meta go
// through the HTTP handler, as in the TypeScript SDK. No scenario is
// pending: every file passes.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

type scenario struct {
	ID       string `yaml:"id"`
	Title    string `yaml:"title"`
	Profiles []any  `yaml:"profiles"`
	Config   struct {
		App       string `yaml:"app"`
		K         int    `yaml:"k"`
		Jobs      string `yaml:"jobs"`
		Views     string `yaml:"views"`
		Collector *struct {
			Routes  []string `yaml:"routes"`
			Origins []string `yaml:"origins"`
		} `yaml:"collector"`
		Props               map[string][]string  `yaml:"props"`
		Modules             *struct{ Depth int } `yaml:"modules"`
		EventsWithoutPerson []string             `yaml:"events_without_person"`
	} `yaml:"config"`
	Defaults struct {
		IP        string `yaml:"ip"`
		UserAgent string `yaml:"user_agent"`
	} `yaml:"defaults"`
	Steps []step `yaml:"steps"`
}

type step struct {
	At        string `yaml:"at"`
	IP        string `yaml:"ip"`
	UserAgent string `yaml:"user_agent"`
	UserID    string `yaml:"user_id"`
	AsUsers   *struct {
		Prefix string `yaml:"prefix"`
		Count  int    `yaml:"count"`
	} `yaml:"as_users"`
	View *struct {
		Path        string  `yaml:"path"`
		Route       *string `yaml:"route"`
		Method      string  `yaml:"method"`
		Status      int     `yaml:"status"`
		Referrer    string  `yaml:"referrer"`
		ContentType string  `yaml:"content_type"`
		Prefetch    bool    `yaml:"prefetch"`
	} `yaml:"view"`
	Track *struct {
		Name  string         `yaml:"name"`
		Props map[string]any `yaml:"props"`
	} `yaml:"track"`
	Collect *struct {
		Route    string `yaml:"route"`
		Referrer string `yaml:"referrer"`
		At       string `yaml:"at"`
		Origin   string `yaml:"origin"`
	} `yaml:"collect"`
	Run   string `yaml:"run"`
	Query any    `yaml:"query"`
	Scan  *struct {
		Forbid []string `yaml:"forbid"`
	} `yaml:"scan"`
	Configure map[string]any `yaml:"configure"`
	Expect    map[string]any `yaml:"expect"`
}

func loadScenario(t *testing.T, path string) *scenario {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	dec := yaml.NewDecoder(bytes.NewReader(b))
	dec.KnownFields(true)
	var s scenario
	if err := dec.Decode(&s); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	if s.ID == "" || len(s.Steps) == 0 || len(s.Profiles) == 0 {
		t.Fatalf("%s: a scenario needs an id, profiles and steps", path)
	}
	return &s
}

func TestScenarioFilesAreTheOnesThisRunnerKnows(t *testing.T) {
	files, err := filepath.Glob("../spec/scenarios/*.yaml")
	if err != nil || len(files) < 15 {
		t.Fatalf("scenario files: %v, %v", files, err)
	}
	for _, f := range files {
		name := filepath.Base(f)
		s := loadScenario(t, f)
		if !strings.HasPrefix(name, s.ID+"-") {
			t.Errorf("%s: id %s does not match the name", name, s.ID)
		}
	}
}

func TestScenarios(t *testing.T) {
	files, _ := filepath.Glob("../spec/scenarios/*.yaml")
	sort.Strings(files)
	for _, f := range files {
		name := filepath.Base(f)
		s := loadScenario(t, f)
		t.Run(strings.TrimSuffix(name, ".yaml"), func(t *testing.T) {
			for _, p := range s.Profiles {
				profile, ok := p.(string)
				if !ok {
					// A custom profile (spec "Custom profiles"); only Z16 has one.
					profile = "custom"
				}
				t.Run(profile, func(t *testing.T) {
					eachBackend(t, func(t *testing.T, db *testDB) {
						if err := runScenario(t, s, p, db); err != nil {
							t.Fatal(err)
						}
					})
				})
			}
		})
	}
}

var isoTime = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$`)

type who struct{ userID, ip, ua string }

func whoes(st step, s *scenario) []who {
	ua := st.UserAgent
	if ua == "" {
		ua = s.Defaults.UserAgent
	}
	if st.AsUsers != nil {
		var out []who
		for i := 1; i <= st.AsUsers.Count; i++ {
			out = append(out, who{fmt.Sprintf("%s%02d", st.AsUsers.Prefix, i), fmt.Sprintf("198.51.100.%d", i), ua})
		}
		return out
	}
	ip := st.IP
	if ip == "" {
		ip = s.Defaults.IP
	}
	return []who{{st.UserID, ip, ua}}
}

type env struct {
	t        *testing.T
	s        *scenario
	db       *testDB
	ex       Executor
	base     Config
	z        *Zaehlwerk
	clock    atomic.Int64
	name     string
	mu       sync.Mutex
	warnings []string
	checks   int
}

// warn records a warning; the jobs warn from their own goroutines.
func (e *env) warn(code string) {
	e.mu.Lock()
	e.warnings = append(e.warnings, code)
	e.mu.Unlock()
}

func runScenario(t *testing.T, s *scenario, profile any, db *testDB) error {
	ps, err := LoadProfiles()
	if err != nil {
		return err
	}
	var rules Profile
	var name string
	var custom *CustomProfile
	var profileID string
	if n, ok := profile.(string); ok {
		id, ok := ps.Resolve(n)
		if !ok {
			return fmt.Errorf("unknown profile %s", n)
		}
		name, rules, profileID = n, ps.ByID[id], n
	} else {
		// A custom profile (spec "Custom profiles") is written in the file
		// with the fields of the profile document.
		b, err := json.Marshal(profile)
		if err != nil {
			return err
		}
		dec := json.NewDecoder(bytes.NewReader(b))
		dec.DisallowUnknownFields()
		custom = &CustomProfile{}
		if err := dec.Decode(custom); err != nil {
			return fmt.Errorf("custom profile: %w", err)
		}
		rc, err := ResolveCustomProfile(*custom, ps, "profile")
		if err != nil {
			return err
		}
		name, rules = rc.ID, rc.Profile
	}
	e := &env{t: t, s: s, db: db, ex: NewExecutor(db.DB, db.Dialect), name: name}
	first := "2026-12-01T00:00:00Z"
	for _, st := range s.Steps {
		if st.At != "" {
			first = st.At
			break
		}
	}
	e.clock.Store(mustParse(first))
	c := s.Config
	e.base = Config{
		Profile: profileID, CustomProfile: custom, Database: db.DB, Dialect: db.Dialect, App: c.App, K: c.K, Jobs: c.Jobs, Views: c.Views,
		Props: c.Props, EventsWithoutPerson: c.EventsWithoutPerson,
		Now:       e.clock.Load,
		OnWarning: func(w Warning) { e.warn(w.Code) },
	}
	if c.App == "" {
		e.base.App = "test"
	}
	if c.Modules != nil {
		d := c.Modules.Depth
		e.base.ModulesDepth = &d
	}
	if c.Collector != nil {
		e.base.Collector = &CollectorConfig{Routes: c.Collector.Routes, Origins: c.Collector.Origins}
	}
	for _, src := range rules.Visitor.Identity {
		if src == "user_id" {
			// A view or track step hands the user over as a string; a
			// request to the handler carries it in a header.
			e.base.Identify = func(r any) string {
				if req, ok := r.(*http.Request); ok {
					return req.Header.Get("X-Zw-Test-User")
				}
				u, _ := r.(string)
				return u
			}
		}
	}
	// The meta endpoint's rights ask for it; the files do not test access.
	e.base.Authorize = func(*http.Request, Action) bool { return true }
	if e.z, err = New(context.Background(), e.base); err != nil {
		return err
	}
	defer e.z.Close()
	e.z.runner.idle()
	for i, st := range s.Steps {
		if st.At != "" {
			e.clock.Store(mustParse(st.At))
		}
		err := e.run(st)
		// Background work a request started (day close) is done before the next step.
		e.z.runner.idle()
		if err != nil {
			return fmt.Errorf("%s %s, step %d: %w", s.ID, e.name, i+1, err)
		}
	}
	if err := e.onlyOwnTables(); err != nil {
		return err
	}
	if e.checks == 0 {
		return errors.New("the scenario asserted nothing")
	}
	return nil
}

func mustParse(iso string) int64 {
	tm, err := time.Parse(time.RFC3339, iso)
	if err != nil {
		panic(err)
	}
	return tm.UnixMilli()
}

func (e *env) run(st step) error {
	ctx := context.Background()
	switch {
	case st.Configure != nil:
		return e.configure(st)
	case st.Query != nil:
		return e.query(ctx, st)
	case st.Collect != nil:
		return e.collect(st)
	case st.Run != "":
		// The core has no per-job entry point: RunJobs runs rollup, day
		// close and retention in that order, each under its lease.
		_, err := e.z.RunJobs(ctx)
		return err
	case st.View != nil:
		v := st.View
		for _, w := range whoes(st, e.s) {
			h := http.Header{}
			if w.ua != "" {
				h.Set("User-Agent", w.ua)
			}
			if v.Referrer != "" {
				h.Set("Referer", v.Referrer)
			}
			if v.Prefetch {
				h.Set("Sec-Purpose", "prefetch")
			}
			in := RecordInput{Method: orDefault(v.Method, "GET"), Status: v.Status, ContentType: orDefault(v.ContentType, "text/html; charset=utf-8"),
				Headers: h, RemoteAddress: w.ip, Request: w.userID}
			if in.Status == 0 {
				in.Status = 200
			}
			if v.Route != nil {
				in.Route = *v.Route
			}
			if _, err := e.z.Record(ctx, in); err != nil {
				return err
			}
		}
		return nil
	case st.Track != nil:
		for _, w := range whoes(st, e.s) {
			h := http.Header{}
			if w.ua != "" {
				h.Set("User-Agent", w.ua)
			}
			rctx := WithRequest(ctx, Request{Headers: h, RemoteAddress: w.ip, Request: w.userID})
			if err := e.z.Track(rctx, st.Track.Name, st.Track.Props); err != nil {
				return err
			}
		}
		return nil
	case st.Scan != nil:
		if err := e.onlyOwnTables(); err != nil {
			return err
		}
		return e.scan(st.Scan.Forbid)
	}
	if tables, ok := st.Expect["tables"].(map[string]any); ok {
		if err := e.tables(tables); err != nil {
			return err
		}
	}
	e.mu.Lock()
	got := e.warnings
	e.warnings = nil
	e.mu.Unlock()
	if want, ok := st.Expect["warnings"].([]any); ok {
		e.checks++
		var w []string
		for _, x := range want {
			w = append(w, fmt.Sprint(x))
		}
		sort.Strings(w)
		sort.Strings(got)
		if strings.Join(w, ",") != strings.Join(got, ",") {
			return fmt.Errorf("warnings: expected %v, got %v", w, got)
		}
	}
	if want, ok := st.Expect["meta"].(map[string]any); ok {
		return e.checkMeta(want)
	}
	return nil
}

const scenarioOrigin = "https://app.example"

// collect posts the browser beacon to the handler, once for each person
// the step names.
func (e *env) collect(st step) error {
	c := st.Collect
	body := `{"route":` + jsString(c.Route)
	if c.Referrer != "" {
		body += `,"referrer":` + jsString(c.Referrer)
	}
	if c.At != "" {
		body += `,"at":` + jsString(c.At)
	}
	body += "}"
	for _, w := range whoes(st, e.s) {
		req := httptest.NewRequest("POST", scenarioOrigin+"/zw/collect", strings.NewReader(body))
		req.Header.Set("Content-Type", "text/plain;charset=UTF-8")
		req.Header.Set("Origin", orDefault(c.Origin, scenarioOrigin))
		req.Header.Set("Sec-Fetch-Site", map[bool]string{true: "same-origin", false: "cross-site"}[c.Origin == ""])
		if w.ua != "" {
			req.Header.Set("User-Agent", w.ua)
		}
		req.Header.Set("X-Zw-Test-User", w.userID)
		req.RemoteAddr = ""
		if w.ip != "" {
			req.RemoteAddr = w.ip + ":51234"
		}
		rec := httptest.NewRecorder()
		e.z.Handler().ServeHTTP(rec, req)
		e.checks++
		rejected, _ := st.Expect["rejected"].(string)
		if rejected == "" {
			if rec.Code != http.StatusNoContent {
				return fmt.Errorf("collect: beacon refused with %d %s", rec.Code, rec.Body)
			}
			continue
		}
		var got struct{ Error, Reason string }
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code == http.StatusNoContent ||
			got.Error != "invalid_beacon" || got.Reason != rejected {
			return fmt.Errorf("collect: expected rejected %s, got %d %s", rejected, rec.Code, rec.Body)
		}
	}
	return nil
}

// checkMeta compares the listed keys of the meta endpoint's answer.
func (e *env) checkMeta(want map[string]any) error {
	rec := httptest.NewRecorder()
	e.z.Handler().ServeHTTP(rec, httptest.NewRequest("GET", scenarioOrigin+"/zw/api/v1/meta", nil))
	var got map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != http.StatusOK {
		return fmt.Errorf("meta: %d %s", rec.Code, rec.Body)
	}
	for key, w := range want {
		e.checks++
		raw, ok := got[key]
		if !ok {
			return fmt.Errorf("meta has no key %s", key)
		}
		wantJSON, err := json.Marshal(w)
		if err != nil {
			return err
		}
		if string(wantJSON) != string(raw) {
			return fmt.Errorf("meta.%s: expected %s, got %s", key, wantJSON, raw)
		}
	}
	return nil
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

// configure starts a second instance on the same database with the
// scenario's config and the step's settings added. Go's Config is typed,
// so a setting it has no field for cannot even be written: the runner
// reports it as refused, naming it, as the TypeScript SDK does.
func (e *env) configure(st step) error {
	cfg := e.base
	cfg.OnWarning = func(Warning) {}
	// A second instance must not run jobs on the scenario's database.
	cfg.Jobs = "manual"
	var outcome struct {
		started       bool
		code, setting string
	}
	if key := applySetting(&cfg, st.Configure); key != "" {
		outcome.code, outcome.setting = "invalid_config", key
	} else if z, err := New(context.Background(), cfg); err == nil {
		z.Close()
		outcome.started = true
	} else {
		var ce *ConfigError
		if !errors.As(err, &ce) {
			return err
		}
		outcome.code, outcome.setting = "invalid_config", ce.Setting
	}
	e.checks++
	if st.Expect["started"] == true {
		if !outcome.started {
			return fmt.Errorf("configure: expected start, got %s naming %s", outcome.code, outcome.setting)
		}
		return nil
	}
	if outcome.started || outcome.code != st.Expect["error"] || outcome.setting != st.Expect["setting"] {
		return fmt.Errorf("configure: expected %v naming %v, got started=%v %s %s", st.Expect["error"], st.Expect["setting"], outcome.started, outcome.code, outcome.setting)
	}
	return nil
}

// applySetting maps the settings a scenario may add to Config fields. It
// returns the name of a setting it cannot map.
func applySetting(cfg *Config, settings map[string]any) string {
	keys := make([]string, 0, len(settings))
	for k := range settings {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		v := settings[k]
		switch k {
		case "k":
			cfg.K, _ = v.(int)
		case "country":
			cfg.Country = func(string) string { return "" }
		case "identify":
			cfg.Identify = func(any) string { return "" }
		case "accessLog":
			b, _ := v.(bool)
			cfg.AccessLog = &b
		case "collector":
			c := &CollectorConfig{}
			if m, ok := v.(map[string]any); ok {
				if routes, ok := m["routes"].([]any); ok {
					c.Routes = []string{}
					for _, r := range routes {
						c.Routes = append(c.Routes, fmt.Sprint(r))
					}
				}
			}
			cfg.Collector = c
		case "retention":
			m, _ := v.(map[string]any)
			for rk, rv := range m {
				n, _ := rv.(int)
				switch rk {
				case "rawDays":
					cfg.Retention.RawDays = &n
				case "rollupDayMonths":
					cfg.Retention.RollupDayMonths = &n
				case "rollupHourMonths":
					cfg.Retention.RollupHourMonths = &n
				default:
					return "retention." + rk
				}
			}
		default:
			return k
		}
	}
	return ""
}

func (e *env) allTables(ctx context.Context) ([]string, error) {
	q := "SELECT name FROM sqlite_master WHERE type = 'table'"
	if e.db.Dialect == Postgres {
		q = "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()"
	}
	rows, err := e.ex.Query(ctx, q)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, r := range rows {
		out = append(out, asString(r["name"]))
	}
	return out, nil
}

// onlyOwnTables checks that every table carries the prefix: the scan
// covers every table, so a table without it would go unscanned.
func (e *env) onlyOwnTables() error {
	names, err := e.allTables(context.Background())
	if err != nil {
		return err
	}
	for _, n := range names {
		if !strings.HasPrefix(n, "zw_") && !strings.HasPrefix(n, "sqlite_") {
			return fmt.Errorf("table %s without the prefix zw_ exists", n)
		}
	}
	return nil
}

func (e *env) scan(forbid []string) error {
	ctx := context.Background()
	names, err := e.allTables(ctx)
	if err != nil {
		return err
	}
	for _, t := range names {
		rows, err := e.ex.Query(ctx, "SELECT * FROM "+t)
		if err != nil {
			return err
		}
		var b strings.Builder
		for _, r := range rows {
			for _, v := range r {
				b.WriteString(cellText(v))
				b.WriteByte('\n')
			}
		}
		text := strings.ToLower(b.String())
		for _, f := range forbid {
			e.checks++
			if strings.Contains(text, strings.ToLower(f)) {
				return fmt.Errorf("forbidden value %s is stored in %s", f, t)
			}
		}
	}
	return nil
}

func cellText(v any) string {
	switch v := v.(type) {
	case string:
		return v
	case []byte:
		return string(v)
	case nil:
		return "null"
	case time.Time:
		return v.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	return fmt.Sprint(v)
}

func (e *env) tables(tables map[string]any) error {
	ctx := context.Background()
	names := make([]string, 0, len(tables))
	for n := range tables {
		names = append(names, n)
	}
	sort.Strings(names)
	type tbl struct {
		name       string
		want, have []map[string]any
	}
	var loaded []tbl
	for _, n := range names {
		if !regexp.MustCompile(`^zw_[a-z_]+$`).MatchString(n) {
			return fmt.Errorf("%s is not a Zählwerk table name", n)
		}
		rows, err := e.ex.Query(ctx, "SELECT * FROM "+n)
		if err != nil {
			return err
		}
		t := tbl{name: n}
		for _, r := range rows {
			t.have = append(t.have, r)
		}
		wantRows, _ := tables[n].([]any)
		for _, w := range wantRows {
			m, _ := w.(map[string]any)
			t.want = append(t.want, m)
		}
		e.checks++
		if len(t.want) != len(t.have) {
			return fmt.Errorf("%s: expected %d rows, found %d: %s", n, len(t.want), len(t.have), canon(rowsAny(t.have)))
		}
		for _, w := range t.want {
			for col := range w {
				if len(t.have) > 0 {
					if _, ok := t.have[0][col]; !ok {
						return fmt.Errorf("%s has no column %s", n, col)
					}
				}
			}
		}
		loaded = append(loaded, t)
	}
	type item struct {
		ti  int
		row map[string]any
	}
	var items []item
	used := make([][]bool, len(loaded))
	for ti, t := range loaded {
		used[ti] = make([]bool, len(t.have))
		for _, w := range t.want {
			items = append(items, item{ti, w})
		}
	}
	var solve func(i int, bind map[string]any) bool
	solve = func(i int, bind map[string]any) bool {
		if i == len(items) {
			return true
		}
		it := items[i]
		for j, have := range loaded[it.ti].have {
			if used[it.ti][j] {
				continue
			}
			next, ok := bindRow(it.row, have, bind)
			if !ok {
				continue
			}
			used[it.ti][j] = true
			if solve(i+1, next) {
				return true
			}
			used[it.ti][j] = false
		}
		return false
	}
	if !solve(0, map[string]any{}) {
		return fmt.Errorf("no one-to-one match of the expected rows (tables %v)", names)
	}
	return nil
}

func rowsAny(rows []map[string]any) []any {
	out := make([]any, len(rows))
	for i, r := range rows {
		m := map[string]any{}
		for k, v := range r {
			if b, ok := v.([]byte); ok {
				v = string(b)
			}
			m[k] = v
		}
		out[i] = m
	}
	return out
}

// bindRow extends bind with one stored row matched against one expected
// row. A `~name` placeholder matches any non-null value; one name always
// means one value, and one value never serves two names.
func bindRow(want, have map[string]any, bind map[string]any) (map[string]any, bool) {
	next := map[string]any{}
	for k, v := range bind {
		next[k] = v
	}
	for col, ev := range want {
		av := have[col]
		if b, ok := av.([]byte); ok {
			av = string(b)
		}
		if s, ok := ev.(string); ok && strings.HasPrefix(s, "~") {
			if av == nil {
				return nil, false
			}
			if seen, ok := next[s]; ok {
				if canon(seen) != canon(av) {
					return nil, false
				}
				continue
			}
			for _, v := range next {
				if canon(v) == canon(av) {
					return nil, false
				}
			}
			next[s] = av
		} else if !same(ev, av) {
			return nil, false
		}
	}
	return next, true
}

// same reports whether a stored value equals the expected one. Times are
// integer ms in storage and ISO strings in files; JSON columns are
// compared as values.
func same(e, a any) bool {
	switch e := e.(type) {
	case nil:
		return a == nil
	case bool:
		if b, ok := a.(bool); ok {
			return b == e
		}
		n, ok := a.(int64)
		return ok && (n == 1) == e
	case int, int64, float64:
		want, _ := toFloat(e)
		got, ok := toFloat(a)
		return ok && got == want
	case string:
		if isoTime.MatchString(e) {
			if n, ok := toFloat(a); ok {
				return int64(n) == mustParse(e)
			}
			s, ok := a.(string)
			if !ok {
				return false
			}
			if s == e {
				return true
			}
			tm, err := time.Parse(time.RFC3339, s)
			return err == nil && tm.UnixMilli() == mustParse(e)
		}
		s, ok := a.(string)
		return ok && s == e
	}
	value := a
	if s, ok := a.(string); ok {
		if err := json.Unmarshal([]byte(s), &value); err != nil {
			return false
		}
	}
	return canon(value) == canon(e)
}

func toFloat(v any) (float64, bool) {
	switch v := v.(type) {
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case float64:
		return v, true
	case string:
		// PostgreSQL drivers may return bigint as text.
		f, err := strconv.ParseFloat(v, 64)
		return f, err == nil && v != ""
	}
	return 0, false
}

// canon is canonical JSON with sorted keys, for exact comparison.
func canon(v any) string {
	switch v := v.(type) {
	case []any:
		parts := make([]string, len(v))
		for i, x := range v {
			parts[i] = canon(x)
		}
		return "[" + strings.Join(parts, ",") + "]"
	case map[string]any:
		keys := make([]string, 0, len(v))
		for k := range v {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		parts := make([]string, len(keys))
		for i, k := range keys {
			parts[i] = strconv.Quote(k) + ":" + canon(v[k])
		}
		return "{" + strings.Join(parts, ",") + "}"
	case int, int64, float64:
		f, _ := toFloat(v)
		return strconv.FormatFloat(f, 'g', -1, 64)
	case []byte:
		return strconv.Quote(string(v))
	case string:
		return strconv.Quote(v)
	case nil:
		return "null"
	}
	return fmt.Sprint(v)
}

// query asks the step's question and compares the answer as the
// scenario format says ("Comparing answers"): scalars exactly, rows,
// suppressed and partial as multisets of canonical JSON.
func (e *env) query(ctx context.Context, st step) error {
	b, err := json.Marshal(st.Query)
	if err != nil {
		return err
	}
	var q struct {
		Actor    string   `json:"actor"`
		Question Question `json:"question"`
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&q); err != nil {
		return fmt.Errorf("query: %w", err)
	}
	if st.Expect == nil {
		return errors.New("a query needs an expect")
	}
	got, err := e.z.Ask(ctx, q.Actor, q.Question)
	e.checks++
	var ref *Refusal
	if errors.As(err, &ref) {
		if st.Expect["error"] != ref.Code {
			return fmt.Errorf("query: expected %v, got refusal %s (%s)", st.Expect["error"], ref.Code, ref.Detail)
		}
		return nil
	}
	if err != nil {
		return err
	}
	if _, ok := st.Expect["error"]; ok {
		return fmt.Errorf("query: expected refusal %v, got an answer", st.Expect["error"])
	}
	want, _ := st.Expect["answer"].(map[string]any)
	have, err := generic(got)
	if err != nil {
		return err
	}
	hm := have.(map[string]any)
	keys := make([]string, 0, len(want))
	for k := range want {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		w, err := generic(want[k])
		if err != nil {
			return err
		}
		h := hm[k]
		if k == "rows" || k == "suppressed" || k == "partial" {
			w, h = multiset(w), multiset(h)
		}
		if canon(w) != canon(h) {
			return fmt.Errorf("answer %s: expected %s, got %s", k, canon(w), canon(h))
		}
		e.checks++
	}
	return nil
}

// generic turns v into JSON values (maps, slices, json.Number, strings,
// bools, nil), so YAML expectations and answers compare alike.
func generic(v any) (any, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	var out any
	return out, dec.Decode(&out)
}

// multiset is a list's canonical elements, sorted.
func multiset(v any) any {
	list, _ := v.([]any)
	parts := make([]string, len(list))
	for i, x := range list {
		parts[i] = canon(x)
	}
	sort.Strings(parts)
	out := make([]any, len(parts))
	for i, p := range parts {
		out[i] = p
	}
	return out
}
