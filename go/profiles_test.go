package zaehlwerk

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/vxrz/zaehlwerk/go/internal/assets"
)

func loadForTest(t *testing.T) *Profiles {
	t.Helper()
	ps, err := LoadProfiles()
	if err != nil {
		t.Fatal(err)
	}
	return ps
}

func TestLoadProfilesReadsTheShippedFile(t *testing.T) {
	ps := loadForTest(t)
	if len(ps.IDs) != 3 {
		t.Fatalf("want 3 built-in profiles, got %v", ps.IDs)
	}
	for _, id := range ps.IDs {
		p := ps.ByID[id]
		if p.K.Min < 1 || p.PerPersonViews || !p.Rollups.Day.Enabled {
			t.Errorf("%s breaks a rule that every profile meets", id)
		}
	}
}

// document returns the shipped document with change applied to it.
func document(t *testing.T, change func(doc map[string]any)) []byte {
	t.Helper()
	b, err := assets.Read("profiles.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	change(doc)
	out, _ := json.Marshal(doc)
	return out
}

func wantProfileError(t *testing.T, err error, path string) {
	t.Helper()
	var pe *ProfileError
	if !errors.As(err, &pe) {
		t.Fatalf("want a ProfileError for %s, got %v", path, err)
	}
	if pe.Path != path {
		t.Fatalf("want path %s, got %s (%v)", path, pe.Path, err)
	}
}

func TestParseProfilesNamesTheField(t *testing.T) {
	ps := loadForTest(t)
	first := ps.IDs[0]
	for _, tc := range []struct {
		name   string
		change func(p map[string]any)
		path   string
	}{
		{"unknown field", func(p map[string]any) { p["typo"] = 1 }, "profiles.%s.typo"},
		{"k below min", func(p map[string]any) { p["k"] = map[string]any{"default": 1, "min": 2} }, "profiles.%s.k.default"},
		{"per person views", func(p map[string]any) { p["per_person_views"] = true }, "profiles.%s.per_person_views"},
		{"wrong type", func(p map[string]any) { p["referrer_host"] = "yes" }, "profiles.%s.referrer_host"},
		{"day rollup off", func(p map[string]any) { p["rollups"].(map[string]any)["day"].(map[string]any)["enabled"] = false }, "profiles.%s.rollups.day.enabled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			data := document(t, func(doc map[string]any) {
				tc.change(doc["profiles"].(map[string]any)[first].(map[string]any))
			})
			_, err := ParseProfiles(data)
			wantProfileError(t, err, strings.Replace(tc.path, "%s", first, 1))
		})
	}
	_, err := ParseProfiles([]byte("{"))
	wantProfileError(t, err, "document")
}

func TestAliasesAreAcceptedWhereAnIDIs(t *testing.T) {
	ps := loadForTest(t)
	target := ps.IDs[len(ps.IDs)-1]
	data := document(t, func(doc map[string]any) {
		doc["aliases"] = map[string]any{"staff": target}
	})
	with, err := ParseProfiles(data)
	if err != nil {
		t.Fatal(err)
	}
	if id, ok := with.Resolve("staff"); !ok || id != target {
		t.Fatalf("alias resolves to %q, %v", id, ok)
	}
	// A custom profile may extend an alias but not take its name.
	r, err := ResolveCustomProfile(CustomProfile{ID: "mine", For: "x", Extends: "staff"}, with, "profile")
	if err != nil || r.Extends != "staff" || r.Profile.K != with.ByID[target].K {
		t.Fatalf("extends an alias: %v %+v", err, r)
	}
	_, err = ResolveCustomProfile(CustomProfile{ID: "staff", For: "x", Extends: target}, with, "profile")
	wantProfileError(t, err, "profile.id")

	for name, alias := range map[string]any{
		"unknown target": map[string]any{"staff": "nope"},
		"built-in name":  map[string]any{ps.IDs[0]: target},
	} {
		_, err := ParseProfiles(document(t, func(doc map[string]any) { doc["aliases"] = alias }))
		if err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

func intp(n int) *int       { return &n }
func boolp(b bool) *bool    { return &b }
func strp(s string) *string { return &s }

func TestCustomProfileRules(t *testing.T) {
	ps := loadForTest(t)
	base := ps.IDs[len(ps.IDs)-1]
	ok := CustomProfile{ID: "small-team", For: "A team of eight", Extends: base, K: &CustomK{Default: intp(3), Min: intp(3)}}
	r, err := ResolveCustomProfile(ok, ps, "profile")
	if err != nil {
		t.Fatal(err)
	}
	if r.Profile.K.Min != 3 || r.Profile.Visitor.HashKept != ps.ByID[base].Visitor.HashKept {
		t.Fatalf("fields not merged over %s: %+v", base, r.Profile)
	}
	for _, tc := range []struct {
		name string
		c    CustomProfile
		path string
	}{
		{"bad id", CustomProfile{ID: "Bad Id", For: "x", Extends: base}, "profile.id"},
		{"built-in id", CustomProfile{ID: base, For: "x", Extends: base}, "profile.id"},
		{"empty for", CustomProfile{ID: "a", For: " ", Extends: base}, "profile.for"},
		{"newline in for", CustomProfile{ID: "a", For: "a\nb", Extends: base}, "profile.for"},
		{"unknown extends", CustomProfile{ID: "a", For: "x", Extends: "nope"}, "profile.extends"},
		{"k min 0", CustomProfile{ID: "a", For: "x", Extends: base, K: &CustomK{Default: intp(0), Min: intp(0)}}, "profile.k.min"},
		{"k default under min", CustomProfile{ID: "a", For: "x", Extends: base, K: &CustomK{Default: intp(1), Min: intp(4)}}, "profile.k.default"},
		{"per person views", CustomProfile{ID: "a", For: "x", Extends: base, PerPersonViews: boolp(true)}, "profile.per_person_views"},
		{"device storage", CustomProfile{ID: "a", For: "x", Extends: base, DeviceStorage: strp("cookie")}, "profile.device_storage"},
		{"no identity", CustomProfile{ID: "a", For: "x", Extends: base, Visitor: &CustomVisitor{Identity: &[]string{}}}, "profile.visitor.identity"},
		{"day rollup off", CustomProfile{ID: "a", For: "x", Extends: base, Rollups: &CustomRollups{Day: &CustomRollup{Enabled: boolp(false)}}}, "profile.rollups.day.enabled"},
		{"raw retention under 1 day", CustomProfile{ID: "a", For: "x", Extends: "product", RawRetention: &RawRetention{Days: 0}}, "profile.raw_retention"},
		{"hourly rollup at day resolution", CustomProfile{ID: "a", For: "x", Extends: base, Rollups: &CustomRollups{Hour: &CustomRollup{Enabled: boolp(true), RetentionMonths: intp(1)}}}, "profile.rollups.hour.enabled"},
		{"hourly rollup with day close", CustomProfile{ID: "a", For: "x", Extends: "product", RawRetention: &RawRetention{DayClose: true}}, "profile.rollups.hour.enabled"},
		{"rollup retention under 1 month", CustomProfile{ID: "a", For: "x", Extends: "product", Rollups: &CustomRollups{Day: &CustomRollup{RetentionMonths: intp(0)}}}, "profile.rollups.day.retention_months"},
		{"default country without allowed", CustomProfile{ID: "a", For: "x", Extends: base, Country: &CustomCountry{Default: boolp(true), Allowed: boolp(false)}}, "profile.country.default"},
		{"required access log not enabled", CustomProfile{ID: "a", For: "x", Extends: base, AccessLog: &CustomAccessLog{Enabled: boolp(false), Required: boolp(true)}}, "profile.access_log.enabled"},
		{"no base, fields missing", CustomProfile{ID: "a", For: "x"}, "profile.visitor"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := ResolveCustomProfile(tc.c, ps, "profile")
			wantProfileError(t, err, tc.path)
		})
	}
}
