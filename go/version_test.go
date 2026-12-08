package zaehlwerk

import (
	"regexp"
	"testing"
)

// scripts/go-release.sh tags go/v<Version>, so Version must be a semantic
// version without the "v" (a suffix such as "-dev" or "-rc.1" is allowed
// and makes a pre-release tag).
func TestVersionIsSemver(t *testing.T) {
	if !regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$`).MatchString(Version) {
		t.Fatalf("Version %q is not a semantic version", Version)
	}
}
