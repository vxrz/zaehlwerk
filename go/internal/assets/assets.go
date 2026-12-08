// Package assets embeds the files generated from spec/ and the dashboard
// (decision 0010): profiles.json, the SQL migrations per dialect and the
// dashboard bundle. scripts/sdk-assets.sh writes them into files/; they
// are not committed on main.
package assets

import (
	"embed"
	"fmt"
	"io/fs"
)

//go:embed all:files
var files embed.FS

// Read returns a generated file by its path inside files/, such as
// "profiles.json" or "schema/sqlite/0001_zw_init.sql".
func Read(name string) ([]byte, error) {
	b, err := fs.ReadFile(files, "files/"+name)
	if err != nil {
		return nil, fmt.Errorf("zaehlwerk: generated file %q is missing; run scripts/sdk-assets.sh: %w", name, err)
	}
	return b, nil
}

// List returns the names of the files directly inside a directory of
// files/, such as "schema/sqlite", in name order.
func List(dir string) ([]string, error) {
	entries, err := fs.ReadDir(files, "files/"+dir)
	if err != nil {
		return nil, fmt.Errorf("zaehlwerk: generated directory %q is missing; run scripts/sdk-assets.sh: %w", dir, err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	return names, nil
}
