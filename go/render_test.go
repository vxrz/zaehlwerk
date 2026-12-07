package zaehlwerk

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const snapshotDir = "../ts/packages/zaehlwerk/src/compliance/__snapshots__"

// pinned describes a configuration with the version the TypeScript
// snapshots use, so a release leaves them alone.
func pinned(t *testing.T, c Config) *Description {
	t.Helper()
	d, err := DescribeConfiguration(c)
	if err != nil {
		t.Fatal(err)
	}
	d.Software.Version = "0.0.0-test"
	return d
}

func stewardConfig(t *testing.T) Config {
	t.Helper()
	for _, c := range loadCases(t) {
		if strings.HasPrefix(c.File, "steward.") {
			return configFromCase(t, c.Config)
		}
	}
	t.Fatal("the Steward case is missing")
	return Config{}
}

func customSmallTeam() Config {
	return Config{CustomProfile: &CustomProfile{
		ID: "small-team", For: "Tools used by a team of eight", Extends: "internal-betrvg",
		K:     &CustomK{Default: intp(3), Min: intp(3)},
		Query: &CustomQuery{SuppressedRows: strp("show")},
	}}
}

func firstDifference(got, want string) string {
	g, w := strings.Split(got, "\n"), strings.Split(want, "\n")
	for i := 0; i < len(g) && i < len(w); i++ {
		if g[i] != w[i] {
			return fmt.Sprintf("line %d\n got: %s\nwant: %s", i+1, g[i], w[i])
		}
	}
	return "different length"
}

// The annex is compared with the TypeScript snapshots byte for byte: the
// wording is the same, not only the headings and facts.
func TestRenderMatchesTheTypeScriptSnapshots(t *testing.T) {
	withoutPerson := stewardConfig(t)
	withoutPerson.EventsWithoutPerson = []string{"monitor.check_ran"}
	cases := []struct {
		snapshot string
		locale   Locale
		config   Config
	}{
		{"steward.internal-betrvg", English, stewardConfig(t)},
		{"steward.internal-betrvg", German, stewardConfig(t)},
		{"without-person.internal-betrvg", English, withoutPerson},
		{"without-person.internal-betrvg", German, withoutPerson},
		{"custom.small-team", English, customSmallTeam()},
		{"custom.small-team", German, customSmallTeam()},
		{"defaults.public-site", English, Config{Profile: "public-site", Collector: &CollectorConfig{}}},
		{"overrides.product", German, Config{
			Profile: "product", App: "shop", K: 10,
			Retention: Retention{RawDays: intp(1), RollupHourMonths: intp(1), RollupDayMonths: intp(12)},
			Identify:  func(any) string { return "" }, Country: func(string) string { return "" }, Jobs: "manual",
			Collector: &CollectorConfig{Routes: []string{}},
		}},
	}
	for _, tc := range cases {
		name := tc.snapshot + "." + string(tc.locale)
		t.Run(name, func(t *testing.T) {
			want, err := os.ReadFile(filepath.Join(snapshotDir, name+".md"))
			if err != nil {
				t.Fatal(err)
			}
			got := RenderCompliance(pinned(t, tc.config), tc.locale)
			if got != string(want) {
				t.Fatalf("differs from the TypeScript snapshot %s.md\n%s", name, firstDifference(got, string(want)))
			}
		})
	}
}

func headings(md string) []string {
	var out []string
	for _, l := range strings.Split(md, "\n") {
		if strings.HasPrefix(l, "#") {
			out = append(out, strings.TrimLeft(l, "# "))
		}
	}
	return out
}

func TestRenderHasTheSameHeadingsForEveryProfile(t *testing.T) {
	for _, loc := range []Locale{English, German} {
		var first []string
		for _, id := range []string{"public-site", "product", "internal-betrvg"} {
			on := true
			h := headings(RenderCompliance(pinned(t, Config{Profile: id, AccessLog: &on}), loc))
			if len(h) != 8 {
				t.Fatalf("%s: %d headings", loc, len(h))
			}
			if first == nil {
				first = h
			}
			if strings.Join(h, "|") != strings.Join(first, "|") {
				t.Errorf("%s/%s: headings differ: %v", loc, id, h)
			}
		}
	}
}

func TestRenderStatesWhatTheConfigurationSets(t *testing.T) {
	for _, tc := range []struct {
		config Config
		text   string
	}{
		{Config{Profile: "product", Collector: &CollectorConfig{}}, "for any route template"},
		{Config{Profile: "product", Collector: &CollectorConfig{RoutesFunc: func(string) bool { return false }}}, "for routes the application accepts"},
		{Config{Profile: "product"}, "Page views from the browser: off."},
		{Config{Profile: "product", Views: "none"}, "Server page views: none."},
		{Config{Profile: "product", Views: "all"}, "every request that matches a route"},
		{Config{Profile: "product", Jobs: "auto"}, "Deletion runs automatically in the application."},
		{Config{Profile: "product", JobsDriver: testDriver{}}, "workflows in the operator's job system"},
		{Config{Profile: "internal-betrvg", Jobs: "manual"}, "salt and single events are still stored"},
		{Config{Profile: "product", Now: func() int64 { return 0 }}, "Times come from a clock the application provides"},
	} {
		if md := RenderCompliance(pinned(t, tc.config), English); !strings.Contains(md, tc.text) {
			t.Errorf("want %q in the annex for %+v", tc.text, tc.config)
		}
	}
	if strings.Contains(RenderCompliance(pinned(t, Config{Profile: "product"}), English), "clock the application provides") {
		t.Error("a host clock is named without one")
	}
	de := RenderCompliance(pinned(t, Config{Profile: "public-site"}), German)
	if !strings.Contains(de, "Es wird kein Zugriffsprotokoll geführt.") || strings.Contains(de, "exportiert") {
		t.Error("German annex without an access log")
	}
	informal := regexp.MustCompile(`(?i)\b(du|dich|dir|dein\w*)\b`)
	if informal.MatchString(RenderCompliance(pinned(t, stewardConfig(t)), German)) {
		t.Error("the German annex addresses someone informally")
	}
}

func TestRenderLeavesPurposeToTheOperatorAndClaimsNoLegalAssessment(t *testing.T) {
	d := pinned(t, Config{Profile: "internal-betrvg"})
	en, de := RenderCompliance(d, English), RenderCompliance(d, German)
	for _, s := range []string{"_Purpose: to be filled in by the operator._", "the legal assessment stays with the parties", d.Fingerprint, "Zählwerk 0.0.0-test"} {
		if !strings.Contains(en, s) {
			t.Errorf("missing %q", s)
		}
	}
	for _, s := range []string{"_Zweck: vom Betreiber zu ergänzen._", "Die rechtliche Bewertung bleibt bei den Parteien"} {
		if !strings.Contains(de, s) {
			t.Errorf("missing %q", s)
		}
	}
}

type testDriver struct{}

func (testDriver) Name() string { return "test" }
