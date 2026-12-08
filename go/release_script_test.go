package zaehlwerk

// scripts/go-release.sh (prepare and verify), run on a small repository
// that has the same shape as this one: a module in go/, generated files
// that are gitignored, and a bare origin with main on it.

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestGoReleaseScript(t *testing.T) {
	for _, tool := range []string{"git", "bash", "go", "sed", "tar", "find"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("%s is not installed", tool)
		}
	}
	script, err := os.ReadFile("../scripts/go-release.sh")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	origin := filepath.Join(root, "origin.git")
	repo := filepath.Join(root, "repo")
	write := func(name, content string, mode os.FileMode) {
		p := filepath.Join(repo, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), mode); err != nil {
			t.Fatal(err)
		}
	}
	run := func(wantOK bool, name string, args ...string) string {
		t.Helper()
		cmd := exec.Command(name, args...)
		cmd.Dir = repo
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null",
			"GIT_AUTHOR_NAME=T", "GIT_AUTHOR_EMAIL=t@example.test",
			"GIT_COMMITTER_NAME=T", "GIT_COMMITTER_EMAIL=t@example.test")
		out, err := cmd.CombinedOutput()
		if (err == nil) != wantOK {
			t.Fatalf("%s %v: err=%v\n%s", name, args, err, out)
		}
		return string(out)
	}

	write(".gitignore", "ts/node_modules/\n/go/internal/assets/files/*\n!/go/internal/assets/files/.gitkeep\n", 0o644)
	write("go/go.mod", "module github.com/vxrz/zaehlwerk/go\n\ngo 1.21\n", 0o644)
	write("go/go.sum", "", 0o644)
	write("go/internal/assets/files/.gitkeep", "", 0o644)
	write("go/zaehlwerk.go", `package zaehlwerk

import _ "embed"

const Version = "0.1.0"

//go:embed internal/assets/files/profiles.json
var profiles []byte

func LoadProfiles() ([]byte, error) { return profiles, nil }
`, 0o644)
	// Stands in for the TypeScript tooling.
	write("scripts/sdk-assets.sh", "#!/usr/bin/env bash\nset -e\ncd \"$(dirname \"$0\")/..\"\nmkdir -p go/internal/assets/files\necho '{}' > go/internal/assets/files/profiles.json\n", 0o755)
	write("scripts/go-release.sh", string(script), 0o755)
	if err := os.MkdirAll(filepath.Join(repo, "ts/node_modules"), 0o755); err != nil {
		t.Fatal(err)
	}
	run(true, "git", "init", "-q", "-b", "main")
	run(true, "git", "add", ".")
	run(true, "git", "commit", "-q", "-m", "main")
	run(true, "git", "init", "-q", "--bare", "-b", "main", origin)
	run(true, "git", "remote", "add", "origin", origin)
	run(true, "git", "push", "-q", "origin", "main")
	run(true, "git", "fetch", "-q", "origin", "main")
	mainCommit := strings.TrimSpace(run(true, "git", "rev-parse", "HEAD"))

	// A version that Version does not name, and one that is no version.
	if out := run(false, "scripts/go-release.sh", "prepare", "0.2.0"); !strings.Contains(out, "Version") {
		t.Errorf("prepare 0.2.0: %s", out)
	}
	run(false, "scripts/go-release.sh", "prepare", "v0.1.0")

	out := run(true, "scripts/go-release.sh", "prepare", "0.1.0")
	if !strings.Contains(out, "Tagged go/v0.1.0") {
		t.Fatalf("prepare: %s", out)
	}
	// The tag is a commit on no branch: main plus the generated files.
	if got := strings.TrimSpace(run(true, "git", "rev-parse", "go/v0.1.0^")); got != mainCommit {
		t.Errorf("parent %s, want %s", got, mainCommit)
	}
	if got := strings.TrimSpace(run(true, "git", "diff", "--name-only", "go/v0.1.0^", "go/v0.1.0")); got != "go/internal/assets/files/profiles.json" {
		t.Errorf("the tag changes %q", got)
	}
	if got := strings.TrimSpace(run(true, "git", "rev-parse", "main")); got != mainCommit {
		t.Errorf("main moved to %s", got)
	}
	if got := run(true, "git", "branch", "--contains", "go/v0.1.0"); strings.TrimSpace(got) != "" {
		t.Errorf("the tag is on a branch: %s", got)
	}
	// A second prepare refuses: the tag exists.
	run(false, "scripts/go-release.sh", "prepare", "0.1.0")

	run(true, "git", "checkout", "-q", "--detach", "go/v0.1.0")
	if out := run(true, "scripts/go-release.sh", "verify", "go/v0.1.0"); !strings.Contains(out, "is a valid release") {
		t.Fatalf("verify: %s", out)
	}

	// A tag on main itself carries no generated files and is refused, and
	// so is a tag whose version Version does not name.
	run(true, "git", "checkout", "-q", "--detach", "main")
	run(true, "git", "tag", "go/v0.3.0")
	run(false, "scripts/go-release.sh", "verify", "go/v0.3.0")
	run(true, "git", "tag", "-d", "go/v0.3.0")

	// The consumer program takes its go line from go/go.mod.
	if !strings.Contains(string(script), "go_line=") || strings.Contains(string(script), "go 1.26.0") {
		t.Error("the consumer's go line is not derived from go/go.mod")
	}
}
