package assets

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestProfilesAreGeneratedFromTheSpec(t *testing.T) {
	b, err := Read("profiles.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Profiles map[string]json.RawMessage `json:"profiles"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	// Only ids that keep their name: internal-betrvg is being renamed to
	// workforce (#106), and this test must pass before and after.
	for _, id := range []string{"public-site", "product"} {
		if _, ok := doc.Profiles[id]; !ok {
			t.Errorf("profile %q missing", id)
		}
	}
}

func TestMigrationsAndDashboardArePresent(t *testing.T) {
	for _, name := range []string{
		"schema/sqlite/0001_zw_init.sql",
		"schema/postgres/0001_zw_init.sql",
		"zaehlwerk-dashboard.js",
	} {
		b, err := Read(name)
		if err != nil {
			t.Fatal(err)
		}
		if len(b) == 0 {
			t.Errorf("%s is empty", name)
		}
	}
}

func TestAMissingFileNamesTheScript(t *testing.T) {
	_, err := Read("missing.json")
	if err == nil || !strings.Contains(err.Error(), "sdk-assets.sh") {
		t.Fatalf("got %v", err)
	}
}
