package zaehlwerk

import (
	"context"
	"strconv"
)

// accessRow is one row of the access log as the API reads it.
type accessRow struct {
	id       int64
	at       int64
	actor    string
	action   string
	question string
	outcome  *string
}

// readAccess is the access-log page of one app, newest first: entries
// older than before (when not 0), of one actor and one outcome (when not
// empty), at most limit.
func (s *Store) readAccess(ctx context.Context, app string, limit int, before int64, actor, outcome string) ([]accessRow, error) {
	where := "app = ?"
	args := []any{app}
	if before != 0 {
		where += " AND id < ?"
		args = append(args, before)
	}
	if actor != "" {
		where += " AND actor = ?"
		args = append(args, actor)
	}
	if outcome != "" {
		where += " AND outcome = ?"
		args = append(args, outcome)
	}
	args = append(args, limit)
	rows, err := s.db.Query(ctx, "SELECT id, at, app, actor, action, question, outcome FROM "+s.prefix+"access_log WHERE "+where+" ORDER BY id DESC LIMIT ?", args...)
	if err != nil {
		return nil, err
	}
	out := make([]accessRow, len(rows))
	for i, r := range rows {
		out[i] = accessRow{id: toInt64(r["id"]), at: toInt64(r["at"]), actor: asString(r["actor"]),
			action: asString(r["action"]), question: asString(r["question"])}
		if r["outcome"] != nil {
			o := asString(r["outcome"])
			out[i].outcome = &o
		}
	}
	return out, nil
}

// bumpMeta adds by to a numeric meta value, creating it.
func (s *Store) bumpMeta(ctx context.Context, name string, by, now int64) error {
	p := s.prefix
	_, err := s.db.Exec(ctx, "INSERT INTO "+p+"meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CAST(CAST("+p+"meta.value AS BIGINT) + CAST(excluded.value AS BIGINT) AS TEXT), updated_at = excluded.updated_at",
		name, strconv.FormatInt(by, 10), now)
	return err
}
