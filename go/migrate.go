package zaehlwerk

import (
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"

	"github.com/vxrz/zaehlwerk/go/internal/assets"
)

// StoreError is a refused table prefix or migration name.
type StoreError struct {
	// Code is "invalid_prefix" or "invalid_migration".
	Code    string
	Message string
}

func (e *StoreError) Error() string { return "zaehlwerk: " + e.Message }

var (
	prefixPattern        = regexp.MustCompile(`^[a-z0-9_]{1,16}$`)
	migrationNamePattern = regexp.MustCompile(`^[A-Za-z0-9_.\-]+$`)
	statementEnd         = regexp.MustCompile(`;[ \t]*(?:\r?\n|$)`)
	commentLine          = regexp.MustCompile(`(?m)^\s*--.*$`)
)

// validatePrefix checks a table prefix. Every place that pastes a prefix
// into SQL must call it first; it is what keeps the pasting safe.
func validatePrefix(prefix string) (string, error) {
	if !prefixPattern.MatchString(prefix) {
		return "", &StoreError{"invalid_prefix", "table prefix must match [a-z0-9_]{1,16}"}
	}
	return prefix, nil
}

// Migration is one SQL file of spec/schema.
type Migration struct {
	// Name is the file name without .sql, for example 0001_zw_init.
	Name string
	// SQL has {{prefix}} placeholders.
	SQL string
}

// splitStatements splits on a `;` at the end of a line and drops
// comment-only chunks.
func splitStatements(sqlText string) []string {
	var out []string
	for _, chunk := range statementEnd.Split(sqlText, -1) {
		s := strings.TrimSpace(chunk)
		if strings.TrimSpace(commentLine.ReplaceAllString(s, "")) != "" {
			out = append(out, s)
		}
	}
	return out
}

// loadMigrations reads schema/<dialect>/*.sql from the generated files.
func loadMigrations(d Dialect) ([]Migration, error) {
	names, err := assets.List("schema/" + string(d))
	if err != nil {
		return nil, err
	}
	sort.Strings(names)
	var out []Migration
	for _, f := range names {
		if !strings.HasSuffix(f, ".sql") {
			continue
		}
		b, err := assets.Read("schema/" + string(d) + "/" + f)
		if err != nil {
			return nil, err
		}
		out = append(out, Migration{Name: strings.TrimSuffix(f, ".sql"), SQL: string(b)})
	}
	return out, nil
}

// sqlState is what pgx's PgError (and any driver error with a SQLSTATE)
// offers, so the driver is not imported.
type sqlState interface{ SQLState() string }

// isMissingTable is a SQLite "no such table" or PostgreSQL SQLSTATE 42P01.
func isMissingTable(err error) bool {
	var s sqlState
	if errors.As(err, &s) && s.SQLState() == "42P01" {
		return true
	}
	return err != nil && strings.Contains(err.Error(), "no such table")
}

// Migrate applies the migrations whose `migration/<name>` row is missing
// from `<prefix>meta`, in name order, each in one transaction. It returns
// the names applied. Each migration records itself (spec/schema/README.md).
func Migrate(ctx context.Context, db Executor, prefix string, migrations []Migration) ([]string, error) {
	if _, err := validatePrefix(prefix); err != nil {
		return nil, err
	}
	sorted := append([]Migration{}, migrations...)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Name < sorted[j].Name })
	for _, m := range sorted {
		if !migrationNamePattern.MatchString(m.Name) {
			return nil, &StoreError{"invalid_migration", "bad migration name " + m.Name}
		}
	}
	applied := []string{}
	for _, m := range sorted {
		done := map[string]bool{}
		rows, err := db.Query(ctx, "SELECT name FROM "+prefix+"meta")
		switch {
		case err == nil:
			for _, r := range rows {
				done[asString(r["name"])] = true
			}
		case isMissingTable(err):
			// meta does not exist yet
		default:
			return nil, err
		}
		if done["migration/"+m.Name] {
			continue
		}
		stmts := splitStatements(strings.ReplaceAll(m.SQL, "{{prefix}}", prefix))
		err = db.Tx(ctx, func(tx Executor) error {
			for _, s := range stmts {
				if _, err := tx.Exec(ctx, s); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		applied = append(applied, m.Name)
	}
	return applied, nil
}

func asString(v any) string {
	switch v := v.(type) {
	case string:
		return v
	case []byte:
		return string(v)
	}
	return ""
}
