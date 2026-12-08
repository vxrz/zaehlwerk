package zaehlwerk

import (
	"context"
	"crypto/rand"
	"time"
)

// metaDayCloseLast is the `<prefix>meta` key day close writes: the last
// closed day as YYYY-MM-DD. A salt is created only for a day after it.
const metaDayCloseLast = "job/day_close/last"

// Store reads and writes Zählwerk's tables in the host's database. The SQL
// is the same for both dialects; the dialect picks the schema (the
// migrations) and, in the executor, how placeholders are written.
type Store struct {
	db         Executor
	prefix     string
	migrations []Migration
	now        func() int64
}

// NewStore returns a store over db speaking dialect. The prefix is the
// table prefix, `[a-z0-9_]{1,16}`; "" means "zw_". now is the clock in
// integer ms UTC; nil means the system clock.
func NewStore(db Executor, dialect Dialect, prefix string, now func() int64) (*Store, error) {
	if prefix == "" {
		prefix = "zw_"
	}
	if _, err := validatePrefix(prefix); err != nil {
		return nil, err
	}
	if !dialect.valid() {
		return nil, &StoreError{"invalid_dialect", `dialect must be "sqlite" or "postgres"`}
	}
	ms, err := loadMigrations(dialect)
	if err != nil {
		return nil, err
	}
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	return &Store{db: db, prefix: prefix, migrations: ms, now: now}, nil
}

// Migrate applies pending migrations and returns the names applied.
func (s *Store) Migrate(ctx context.Context) ([]string, error) {
	return Migrate(ctx, s.db, s.prefix, s.migrations)
}

// SaltFor implements SaltSource with the day salts in the database, shared
// by every process that uses it. It creates the salt of a day on first use,
// but only while the day is not closed: it returns nil for a closed day.
func (s *Store) SaltFor(ctx context.Context, day string) ([]byte, error) {
	p := s.prefix
	selectSalt := "SELECT salt FROM " + p + "salt WHERE day = ?"
	rows, err := s.db.Query(ctx, selectSalt, day)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		salt := make([]byte, 32)
		if _, err := rand.Read(salt); err != nil {
			return nil, err
		}
		// A new salt takes the lock on the day-close marker that day close
		// holds until it commits, then inserts only for a day that is not
		// closed: a salt day close deleted cannot come back, also from
		// another process. The marker row is created as day close creates it.
		err := s.db.Tx(ctx, func(tx Executor) error {
			if _, err := tx.Exec(ctx, "INSERT INTO "+p+"meta (name, value, updated_at) VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING",
				metaDayCloseLast, s.now()); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "UPDATE "+p+"meta SET value = value WHERE name = ?", metaDayCloseLast); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "INSERT INTO "+p+"salt (day, salt, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM "+p+"meta WHERE name = ? AND value >= ?) ON CONFLICT (day) DO NOTHING",
				day, salt, s.now(), metaDayCloseLast, day)
			return err
		})
		if err != nil {
			return nil, err
		}
		if rows, err = s.db.Query(ctx, selectSalt, day); err != nil {
			return nil, err
		}
	}
	if len(rows) == 0 {
		return nil, nil
	}
	b, _ := rows[0]["salt"].([]byte)
	return append([]byte{}, b...), nil
}

// InsertEvent stores one event row.
func (s *Store) InsertEvent(ctx context.Context, r EventRow) error {
	var props any
	if r.Props != "" {
		props = r.Props
	}
	_, err := s.db.Exec(ctx,
		"INSERT INTO "+s.prefix+"events (ts, app, kind, name, props, visitor, referrer_host, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		r.TS, r.App, r.Kind, r.Name, props, nullable(r.Visitor), nullable(r.ReferrerHost), nullable(r.Country), r.Device)
	return err
}

func nullable(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}
