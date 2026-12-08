package zaehlwerk

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Dialect is the SQL dialect of the host's database.
type Dialect string

const (
	// SQLite is SQLite 3.35 or newer.
	SQLite Dialect = "sqlite"
	// Postgres is PostgreSQL.
	Postgres Dialect = "postgres"
)

func (d Dialect) valid() bool { return d == SQLite || d == Postgres }

// Row is one result row, by column name. Values are what the driver
// returns: int64, float64, string, []byte, bool or nil.
type Row map[string]any

// Executor runs statements with `?` placeholders. Tx runs fn in a
// transaction and passes it an Executor bound to that transaction; use it,
// not the outer one, inside fn. A nested Tx is a savepoint. An error from
// fn rolls the transaction back and is returned.
type Executor interface {
	Exec(ctx context.Context, sql string, args ...any) (int64, error)
	Query(ctx context.Context, sql string, args ...any) ([]Row, error)
	Tx(ctx context.Context, fn func(Executor) error) error
}

// NewExecutor wraps a database/sql pool. For PostgreSQL it rewrites `?`
// to `$1…$n`. Any driver works; the tests use modernc.org/sqlite and
// pgx's stdlib.
func NewExecutor(db *sql.DB, d Dialect) Executor {
	return &sqlExecutor{conn: db, db: db, dialect: d}
}

// queryer is the part of *sql.DB and *sql.Tx the executor uses.
type queryer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

type sqlExecutor struct {
	conn    queryer
	db      *sql.DB // nil inside a transaction
	tx      *sql.Tx
	dialect Dialect
	depth   *int // savepoints open in this transaction
}

func (e *sqlExecutor) text(q string) string {
	if e.dialect == Postgres {
		return rewritePlaceholders(q)
	}
	return q
}

func (e *sqlExecutor) Exec(ctx context.Context, q string, args ...any) (int64, error) {
	res, err := e.conn.ExecContext(ctx, e.text(q), args...)
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, nil // the driver does not say; the callers do not need it
	}
	return n, nil
}

func (e *sqlExecutor) Query(ctx context.Context, q string, args ...any) ([]Row, error) {
	rows, err := e.conn.QueryContext(ctx, e.text(q), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var out []Row
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := make(Row, len(cols))
		for i, c := range cols {
			row[c] = vals[i]
		}
		out = append(out, row)
	}
	return out, rows.Err()
}

func (e *sqlExecutor) Tx(ctx context.Context, fn func(Executor) error) error {
	if e.tx == nil {
		tx, err := e.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		inner := &sqlExecutor{conn: tx, tx: tx, dialect: e.dialect, depth: new(int)}
		if err := fn(inner); err != nil {
			if rerr := tx.Rollback(); rerr != nil && !errors.Is(rerr, sql.ErrTxDone) {
				return fmt.Errorf("%w (rollback also failed: %v)", err, rerr)
			}
			return err
		}
		return tx.Commit()
	}
	*e.depth++
	name := "zw_sp_" + strconv.Itoa(*e.depth)
	defer func() { *e.depth-- }()
	if _, err := e.tx.ExecContext(ctx, "SAVEPOINT "+name); err != nil {
		return err
	}
	if err := fn(e); err != nil {
		if _, rerr := e.tx.ExecContext(ctx, "ROLLBACK TO "+name); rerr == nil {
			_, _ = e.tx.ExecContext(ctx, "RELEASE "+name)
		}
		return err
	}
	_, err := e.tx.ExecContext(ctx, "RELEASE "+name)
	return err
}

// rewritePlaceholders rewrites `?` placeholders to `$1…$n`, leaving `?`
// inside single-quoted strings, double-quoted identifiers and `--` and
// `/* */` comments alone. Limits, as in the TypeScript SDK: no `$$` or
// `$tag$` dollar quoting and no `E'...'` backslash escapes are
// understood, and the jsonb operators `?`, `?|` and `?&` are taken as
// placeholders.
func rewritePlaceholders(q string) string {
	var out strings.Builder
	n := 0
	for i := 0; i < len(q); {
		c := q[i]
		end := -1
		switch {
		case c == '\'' || c == '"':
			end = i + 1
			// a doubled quote is an escaped quote, so it simply re-opens
			for end < len(q) && q[end] != c {
				end++
			}
			end++
		case c == '-' && i+1 < len(q) && q[i+1] == '-':
			if j := strings.IndexByte(q[i:], '\n'); j >= 0 {
				end = i + j
			} else {
				end = len(q)
			}
		case c == '/' && i+1 < len(q) && q[i+1] == '*':
			if j := strings.Index(q[i+2:], "*/"); j >= 0 {
				end = i + 2 + j + 2
			} else {
				end = len(q)
			}
		}
		switch {
		case end != -1:
			if end > len(q) {
				end = len(q)
			}
			out.WriteString(q[i:end])
			i = end
		case c == '?':
			n++
			out.WriteString("$" + strconv.Itoa(n))
			i++
		default:
			out.WriteByte(c)
			i++
		}
	}
	return out.String()
}
