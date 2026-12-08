package zaehlwerk

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"net/url"
	"os"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

// testDB is a scenario or test database: SQLite in memory, or a fresh
// PostgreSQL schema when ZW_TEST_PG_URL is set.
type testDB struct {
	DB      *sql.DB
	Dialect Dialect
	drop    func()
}

func (d *testDB) Close() { d.drop() }

func openSQLite(t testing.TB) *testDB {
	t.Helper()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	// Each connection to :memory: is its own database.
	db.SetMaxOpenConns(1)
	return &testDB{DB: db, Dialect: SQLite, drop: func() { db.Close() }}
}

func pgURL() string { return os.Getenv("ZW_TEST_PG_URL") }

func openPostgres(t testing.TB) *testDB {
	t.Helper()
	raw := pgURL()
	if raw == "" {
		t.Skip("ZW_TEST_PG_URL is not set")
	}
	var b [6]byte
	_, _ = rand.Read(b[:])
	schema := "zwgo_" + hex.EncodeToString(b[:])
	control, err := sql.Open("pgx", raw)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := control.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	db, err := sql.Open("pgx", u.String())
	if err != nil {
		t.Fatal(err)
	}
	return &testDB{DB: db, Dialect: Postgres, drop: func() {
		db.Close()
		_, _ = control.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		control.Close()
	}}
}

// eachBackend runs fn on SQLite, and on PostgreSQL when it is configured.
func eachBackend(t *testing.T, fn func(t *testing.T, db *testDB)) {
	t.Run("sqlite", func(t *testing.T) {
		db := openSQLite(t)
		t.Cleanup(db.Close) // registered first, so it runs after instances closed by their own cleanup
		fn(t, db)
	})
	t.Run("postgres", func(t *testing.T) {
		db := openPostgres(t)
		t.Cleanup(db.Close)
		fn(t, db)
	})
}
