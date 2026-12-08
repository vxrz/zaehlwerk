package zaehlwerk

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const complianceDir = "../spec/compliance"

type complianceCase struct {
	File        string
	Title       string          `json:"title"`
	Config      map[string]any  `json:"config"`
	Description json.RawMessage `json:"description"`
}

func loadCases(t *testing.T) []complianceCase {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(complianceDir, "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no compliance cases in %s: %v", complianceDir, err)
	}
	var cases []complianceCase
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var c complianceCase
		if err := json.Unmarshal(b, &c); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		c.File = filepath.Base(f)
		cases = append(cases, c)
	}
	return cases
}

func strList(t *testing.T, v any) []string {
	t.Helper()
	if v == nil {
		return nil
	}
	list := []string{}
	for _, e := range v.([]any) {
		list = append(list, e.(string))
	}
	return list
}

// neverCalled stands in for a host function: the description must not call it.
func neverCalled(t *testing.T) func() {
	return func() { t.Error("a host function was called") }
}

// configFromCase maps a case's JSON configuration onto Config. The string
// "<function>" becomes a function that fails the test when called.
func configFromCase(t *testing.T, in map[string]any) Config {
	t.Helper()
	var c Config
	boom := neverCalled(t)
	isFn := func(v any) bool { return v == "<function>" }
	for key, v := range in {
		switch key {
		case "profile":
			if s, ok := v.(string); ok {
				c.Profile = s
				continue
			}
			b, _ := json.Marshal(v)
			dec := json.NewDecoder(bytes.NewReader(b))
			dec.DisallowUnknownFields()
			var cp CustomProfile
			if err := dec.Decode(&cp); err != nil {
				t.Fatalf("custom profile: %v", err)
			}
			c.CustomProfile = &cp
		case "app":
			c.App = v.(string)
		case "k":
			c.K = int(v.(float64))
		case "eventsWithoutPerson":
			c.EventsWithoutPerson = strList(t, v)
		case "identify":
			c.Identify = func(any) string { boom(); return "" }
		case "country":
			c.Country = func(string) string { boom(); return "" }
		case "views":
			if isFn(v) {
				c.ViewsFunc = func(RecordInput) bool { boom(); return false }
			} else {
				c.Views = v.(string)
			}
		case "routes":
			c.RoutesExclude = strList(t, v.(map[string]any)["exclude"])
		case "retention":
			for k, x := range v.(map[string]any) {
				n := int(x.(float64))
				switch k {
				case "rawDays":
					c.Retention.RawDays = &n
				case "rollupHourMonths":
					c.Retention.RollupHourMonths = &n
				case "rollupDayMonths":
					c.Retention.RollupDayMonths = &n
				}
			}
		case "basePath":
			c.BasePath = v.(string)
		case "jobs":
			c.Jobs = v.(string)
		case "accessLog":
			b := v.(bool)
			c.AccessLog = &b
		case "events":
			c.Events = strList(t, v)
		case "props":
			c.Props = map[string][]string{}
			for name, keys := range v.(map[string]any) {
				c.Props[name] = strList(t, keys)
			}
		case "collector":
			col := &CollectorConfig{}
			for k, x := range v.(map[string]any) {
				switch {
				case k == "routes" && isFn(x):
					col.RoutesFunc = func(string) bool { boom(); return false }
				case k == "routes":
					col.Routes = strList(t, x)
				case k == "origins":
					col.Origins = strList(t, x)
				default:
					t.Fatalf("unmapped collector setting %q", k)
				}
			}
			c.Collector = col
		case "onAccess":
			c.OnAccess = func(context.Context, AccessEntry) error { boom(); return nil }
		case "authorize":
			// Not ported yet (HTTP, #144): nothing in the description depends on it.
		default:
			t.Fatalf("unmapped setting %q: extend configFromCase", key)
		}
	}
	return c
}

func withoutSoftware(t *testing.T, d *Description) string {
	t.Helper()
	cp := *d
	cp.Software = nil
	s, err := cp.JSON()
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func compact(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	// The case files hold the bytes of JSON.stringify, laid out for reading.
	// Re-encode them in order, as a reader of the file would see them.
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	tree, err := decodeOrdered(dec)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	writeJS(&b, tree, false)
	return b.String()
}

func TestComplianceCases(t *testing.T) {
	cases := loadCases(t)
	custom := false
	for _, c := range cases {
		custom = custom || strings.HasPrefix(c.File, "custom.")
		t.Run(c.File, func(t *testing.T) {
			d, err := DescribeConfiguration(configFromCase(t, c.Config))
			if err != nil {
				t.Fatal(err)
			}
			if got, want := withoutSoftware(t, d), compact(t, c.Description); got != want {
				t.Fatalf("%s\n got: %s\nwant: %s", c.Title, got, want)
			}
		})
	}
	if !custom {
		t.Error("no case for a custom profile")
	}
}

func TestDescriptionNamesTheSoftwareButFingerprintsWithout(t *testing.T) {
	d, err := DescribeConfiguration(Config{Profile: "product"})
	if err != nil {
		t.Fatal(err)
	}
	if d.Software == nil || d.Software.Name != "zaehlwerk" || d.Software.Version != Version {
		t.Fatalf("software: %+v", d.Software)
	}
	body := *d
	body.Software, body.Fingerprint = nil, ""
	canon, _ := CanonicalJSON(body)
	sum := sha256.Sum256([]byte(canon))
	if d.Fingerprint != "sha256:"+hex.EncodeToString(sum[:]) {
		t.Fatalf("fingerprint %s is not the sha256 of the canonical body", d.Fingerprint)
	}
}

func TestCanonicalJSONSortsKeysAndKeepsArrays(t *testing.T) {
	got, err := CanonicalJSON(map[string]any{"b": []int{2, 1}, "a": map[string]any{"d": 1, "c": nil}})
	if err != nil || got != `{"a":{"c":null,"d":1},"b":[2,1]}` {
		t.Fatalf("%q %v", got, err)
	}
}

func TestJSONMatchesJavaScriptEscaping(t *testing.T) {
	// JSON.stringify leaves < > & and U+2028 alone and escapes controls.
	got, err := CanonicalJSON(map[string]string{"a<b>&": "x y\u0001\n\"\\\u007f"})
	want := "{\"a<b>&\":\"x y\\u0001\\n\\\"\\\\\u007f\"}"
	if err != nil || got != want {
		t.Fatalf("got %q want %q (%v)", got, want, err)
	}
}

func TestDescribeRefusesWhatStartupRefuses(t *testing.T) {
	cases := []struct {
		name    string
		cfg     Config
		setting string
	}{
		{"unknown profile", Config{Profile: "nope"}, "profile"},
		{"k under the minimum", Config{Profile: "internal-betrvg", K: 3}, "k"},
		{"collector without routes", Config{Profile: "internal-betrvg", Collector: &CollectorConfig{}}, "collector"},
		{"identify without user ids", Config{Profile: "public-site", Identify: func(any) string { return "u" }}, "identify"},
		{"retention that lengthens", Config{Profile: "product", Retention: Retention{RawDays: intp(1000)}}, "retention.rawDays"},
		{"raw days under day close", Config{Profile: "internal-betrvg", Retention: Retention{RawDays: intp(1)}}, "retention.rawDays"},
		{"table prefix", Config{Profile: "product", TablePrefix: "Zw-"}, "tablePrefix"},
		{"base path", Config{Profile: "product", BasePath: "zw"}, "basePath"},
		{"access log off where required", Config{Profile: "internal-betrvg", AccessLog: new(bool)}, "accessLog"},
		{"events without person", Config{CustomProfile: &CustomProfile{ID: "a", For: "x", Extends: "product", EventsWithoutPerson: &CustomEventsWithoutPerson{Allowed: new(bool)}}, EventsWithoutPerson: []string{"a.b"}}, "eventsWithoutPerson"},
		{"bots separate", Config{Profile: "product", Bots: "separate"}, "bots"},
		{"custom profile field", Config{CustomProfile: &CustomProfile{ID: "a", For: "x", Extends: "product", K: &CustomK{Default: intp(0), Min: intp(0)}}}, "profile.k.min"},
		{"dashboard theme", Config{Profile: "product", Dashboard: &Dashboard{Theme: map[string]string{"--zw-x": "red;}"}}}, "dashboard.theme.--zw-x"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := DescribeConfiguration(tc.cfg)
			var ce *ConfigError
			if !errors.As(err, &ce) || ce.Setting != tc.setting {
				t.Fatalf("want a ConfigError for %s, got %v", tc.setting, err)
			}
			if !strings.HasPrefix(err.Error(), "zaehlwerk: invalid configuration: "+tc.setting+": ") {
				t.Fatalf("message: %v", err)
			}
		})
	}
}

// With several bad settings the first error is the one TypeScript names:
// basePath is checked before retention, and map keys in sorted order.
func TestFirstErrorFollowsTheTypeScriptOrder(t *testing.T) {
	_, err := DescribeConfiguration(Config{Profile: "product", BasePath: "zw", Retention: Retention{RawDays: intp(1000)}})
	var ce *ConfigError
	if !errors.As(err, &ce) || ce.Setting != "basePath" {
		t.Fatalf("want basePath first, got %v", err)
	}
	for i := 0; i < 20; i++ {
		_, err = DescribeConfiguration(Config{Profile: "product", Props: map[string][]string{"b": {""}, "a": {""}, "c": {""}}})
		if !errors.As(err, &ce) || ce.Setting != "props.a" {
			t.Fatalf("want props.a first, got %v", err)
		}
	}
}

func TestDescribeShowsWhatTheHostSets(t *testing.T) {
	base, _ := DescribeConfiguration(Config{Profile: "internal-betrvg"})
	raised, _ := DescribeConfiguration(Config{Profile: "internal-betrvg", K: 10})
	if raised.Answers.K.Value != 10 || base.Answers.K.Value != 5 || raised.Fingerprint == base.Fingerprint {
		t.Fatalf("k %d/%d", base.Answers.K.Value, raised.Answers.K.Value)
	}
	if base.Clock != "" {
		t.Fatal("no clock expected")
	}
	demo, _ := DescribeConfiguration(Config{Profile: "internal-betrvg", Now: func() int64 { return 0 }})
	if demo.Clock != "host" || demo.Fingerprint == base.Fingerprint {
		t.Fatalf("clock %q", demo.Clock)
	}
	user, _ := DescribeConfiguration(Config{Profile: "product", Identify: func(any) string { return "u" }})
	plain, _ := DescribeConfiguration(Config{Profile: "product"})
	if strings.Join(user.Visitor.Identity, ",") != "user_id,ip_ua" || strings.Join(plain.Visitor.Identity, ",") != "ip_ua" {
		t.Fatalf("identity %v / %v", user.Visitor.Identity, plain.Visitor.Identity)
	}
	off, _ := DescribeConfiguration(Config{Profile: "product"})
	anyRoute, _ := DescribeConfiguration(Config{Profile: "product", Collector: &CollectorConfig{}})
	if off.PageViews.Collector.Routes.Kind != "" || anyRoute.PageViews.Collector.Routes.Kind != "any" {
		t.Fatal("collector routes")
	}
}

func TestDescribeIgnoresTheOrderOfLists(t *testing.T) {
	a, _ := DescribeConfiguration(Config{Profile: "product", Events: []string{"b", "a"}, Props: map[string][]string{"x": {"q", "p"}}})
	b, _ := DescribeConfiguration(Config{Profile: "product", Events: []string{"a", "b"}, Props: map[string][]string{"x": {"p", "q"}}})
	if a.Fingerprint != b.Fingerprint {
		t.Fatal("the order of a list changed the fingerprint")
	}
	if got := strings.Join(a.Events.Declared, ","); got != "a,b,x" {
		t.Fatalf("declared %s", got)
	}
}
