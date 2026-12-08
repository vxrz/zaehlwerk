package zaehlwerk

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Field is one key of a cell or row with its value: a string for a
// dimension or the bucket, an int64 or nil for a metric.
type Field struct {
	Key   string
	Value any
}

// Cell is a cell or row of an answer: the question's dimensions in the
// order asked, then "bucket" (the start of the time bucket, ISO) when the
// question has a granularity, then a row's metrics in the order asked; a
// suppressed metric is nil. It encodes as a JSON object in that order.
type Cell []Field

// Get returns the value of key and whether the cell has it.
func (c Cell) Get(key string) (any, bool) {
	for _, f := range c {
		if f.Key == key {
			return f.Value, true
		}
	}
	return nil, false
}

// MarshalJSON writes the cell as JSON.stringify writes the same object.
func (c Cell) MarshalJSON() ([]byte, error) {
	var b strings.Builder
	b.WriteByte('{')
	for i, f := range c {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(jsString(f.Key))
		b.WriteByte(':')
		switch v := f.Value.(type) {
		case nil:
			b.WriteString("null")
		case string:
			b.WriteString(jsString(v))
		default:
			s, err := jsJSON(v, false)
			if err != nil {
				return nil, err
			}
			b.WriteString(s)
		}
	}
	b.WriteByte('}')
	return []byte(b.String()), nil
}

// SuppressedCell is a suppressed cell and its reason: "below_k" (fewer
// than k distinct visitors) or "complementary" (hidden so that a below_k
// cell cannot be computed from the total).
type SuppressedCell struct {
	Cell   Cell   `json:"cell"`
	Reason string `json:"reason"`
}

// PartialCell is a cell spanning several days whose numbers leave out
// suppressed days.
type PartialCell struct {
	Cell Cell `json:"cell"`
}

// Answer is the answer to a question (spec "Query layer and API").
type Answer struct {
	// Profile is the profile as the host named it, or the custom
	// profile's own id.
	Profile string `json:"profile"`
	// SuppressedRows is the profile's rule for rows below k: "show", or
	// "hide", where suppressed rows are left out and Suppressed and
	// Partial are empty, so a missing row means "none, or fewer than k".
	SuppressedRows string           `json:"suppressed_rows"`
	K              int              `json:"k"`
	Rows           []Cell           `json:"rows"`
	Suppressed     []SuppressedCell `json:"suppressed"`
	Partial        []PartialCell    `json:"partial"`
}

// AccessEntry is what the access log records of a question: its shape,
// never its answer. Action is "stats" for a question and "access_log"
// for a read of the log through the HTTP API; Outcome is "answered" or
// the refusal code. Question is a copy: changing it does not change the
// question Ask answers.
type AccessEntry struct {
	At     int64
	App    string
	Actor  string
	Action string
	// Question is the question, for Action "stats".
	Question Question
	// Read is what was asked of the log, for Action "access_log".
	Read    *AccessRead
	Outcome string
}

// AccessRead is the shape of a read of the access log: the parameters
// the request gave, which are all the log keeps of it.
type AccessRead struct {
	// Format is "json" or "csv".
	Format string
	Limit  int
	// Before is the entry id the page starts below; 0 if not given.
	Before int64
	// Actor and Outcome are the filters; "" if not given.
	Actor, Outcome string
}

// shape is the read as JSON.stringify writes it: format and limit, then
// the parameters that were given.
func (a AccessRead) shape() string {
	s := `{"format":` + jsString(a.Format) + `,"limit":` + strconv.Itoa(a.Limit)
	if a.Before != 0 {
		s += `,"before":` + strconv.FormatInt(a.Before, 10)
	}
	if a.Actor != "" {
		s += `,"actor":` + jsString(a.Actor)
	}
	if a.Outcome != "" {
		s += `,"outcome":` + jsString(a.Outcome)
	}
	return s + "}"
}

// recordRead writes a read of the access log into the log (when it is
// on) and hands it to OnAccess, as a question is.
func (z *Zaehlwerk) recordRead(ctx context.Context, actor string, read AccessRead, outcome string) error {
	e := AccessEntry{At: z.now(), App: z.r.app, Actor: actor, Action: "access_log", Read: &read, Outcome: outcome}
	if z.r.accessLog {
		if _, err := z.store.db.Exec(ctx,
			"INSERT INTO "+z.store.prefix+"access_log (at, app, actor, action, question, outcome) VALUES (?, ?, ?, ?, ?, ?)",
			e.At, e.App, e.Actor, e.Action, read.shape(), e.Outcome); err != nil {
			return err
		}
	}
	if z.cfg.OnAccess != nil {
		return z.cfg.OnAccess(ctx, e)
	}
	return nil
}

const dayMSQuery = 86_400_000

// ErrNoActor is returned by Ask for an empty actor.
var ErrNoActor = errors.New("zaehlwerk: actor must be a non-empty string")

// Ask answers one question for actor, through the query layer every
// consumer uses (spec "Query layer and API"): the profile's rules, k and
// complementary suppression. A question the profile or the format does
// not allow returns a *Refusal as the error, and a nil *Answer. The
// question is written to the access log (when it is on) and handed to
// Config.OnAccess before it is answered, refused ones too; if either
// fails, that error is returned and nothing is answered. A panic in
// OnAccess is not recovered. Ask is safe for concurrent use.
func (z *Zaehlwerk) Ask(ctx context.Context, actor string, q Question) (*Answer, error) {
	if err := z.begin(); err != nil {
		return nil, err
	}
	if actor == "" {
		return nil, ErrNoActor
	}
	p, ref := plan(q, z.planRules())
	if ref != nil {
		if err := z.recordAccess(ctx, actor, q, ref.Code); err != nil {
			return nil, err
		}
		return nil, ref
	}
	if err := z.recordAccess(ctx, actor, q, "answered"); err != nil {
		return nil, err
	}
	var body *answerBody
	var err error
	if p.granularity == "hour" {
		body, err = z.answerHours(ctx, p)
	} else {
		body, err = z.answerDays(ctx, p)
	}
	if err != nil {
		return nil, err
	}
	rule := z.r.profile.Query.SuppressedRows
	if rule == "hide" {
		body = hideSuppressed(body, p)
	}
	return &Answer{Profile: z.r.profileName, SuppressedRows: rule, K: z.r.k,
		Rows: body.rows, Suppressed: body.suppressed, Partial: body.partial}, nil
}

// Dimensions lists the dimensions a question may use, by the rules Ask
// applies, in a fixed order.
func (z *Zaehlwerk) Dimensions() []string { return allowedDimensions(z.planRules()) }

// K is the smallest group an answer shows.
func (z *Zaehlwerk) K() int { return z.r.k }

func (z *Zaehlwerk) planRules() planRules {
	keys := map[string]bool{}
	for _, list := range z.r.props {
		for _, k := range list {
			keys[k] = true
		}
	}
	return planRules{profile: z.r.profile, propKeys: keys, country: z.r.country, moduleDepth: z.depth()}
}

func (z *Zaehlwerk) depth() int {
	if z.cfg.ModulesDepth != nil {
		return *z.cfg.ModulesDepth
	}
	return 1
}

func (z *Zaehlwerk) recordAccess(ctx context.Context, actor string, q Question, outcome string) error {
	e := AccessEntry{At: z.now(), App: z.r.app, Actor: actor, Action: "stats", Question: q.clone(), Outcome: outcome}
	if z.r.accessLog {
		shape, err := q.MarshalJSON()
		if err != nil {
			return err
		}
		if _, err := z.store.db.Exec(ctx,
			"INSERT INTO "+z.store.prefix+"access_log (at, app, actor, action, question, outcome) VALUES (?, ?, ?, ?, ?, ?)",
			e.At, e.App, e.Actor, e.Action, string(shape), e.Outcome); err != nil {
			return err
		}
	}
	if z.cfg.OnAccess != nil {
		return z.cfg.OnAccess(ctx, e)
	}
	return nil
}

type answerBody struct {
	rows       []Cell
	suppressed []SuppressedCell
	partial    []PartialCell
}

// hideSuppressed applies suppressed_rows: hide (decision 0007): the same
// suppression, but fully suppressed rows are left out, and neither they,
// their number nor partial days can be read from the answer.
func hideSuppressed(b *answerBody, p *queryPlan) *answerBody {
	key := func(c Cell) string {
		parts := []string{cellString(c, "bucket")}
		for _, d := range p.dimensions {
			parts = append(parts, cellString(c, d))
		}
		return joinNUL(parts)
	}
	gone := map[string]bool{}
	for _, s := range b.suppressed {
		gone[key(s.Cell)] = true
	}
	out := &answerBody{rows: []Cell{}, suppressed: []SuppressedCell{}, partial: []PartialCell{}}
	for _, r := range b.rows {
		if !gone[key(r)] {
			out.rows = append(out.rows, r)
		}
	}
	return out
}

func cellString(c Cell, key string) string {
	v, _ := c.Get(key)
	s, _ := v.(string)
	return s
}

// rollupDims are the dimension columns of a rollup row; "" means none.
type rollupDims struct {
	kind, name, props, referrerHost, country, device string
}

func dimsOf(r Row) rollupDims {
	return rollupDims{kind: rowString(r["kind"]), name: rowString(r["name"]), props: rowString(r["props"]),
		referrerHost: rowString(r["referrer_host"]), country: rowString(r["country"]), device: rowString(r["device"])}
}

func rowString(v any) string {
	switch v := v.(type) {
	case string:
		return v
	case []byte:
		return string(v)
	case nil:
		return ""
	}
	return ""
}

// valueOf reads a member's value from a rollup row; "" when absent. Day
// rows store a module.<depth> member in name (decision 0008); hour rows
// have the route, so depth > 0 is given for them and the module is
// computed at that depth.
func valueOf(d *rollupDims, member string, props func() (map[string]string, bool), depth int) string {
	if isModuleMember(member) {
		if depth == 0 {
			return d.name
		}
		if d.kind == "view" {
			return moduleOf(d.name, depth)
		}
		return ""
	}
	switch member {
	case "kind":
		return d.kind
	case "name":
		return d.name
	case "referrer_host":
		return d.referrerHost
	case "country":
		return d.country
	case "device":
		return d.device
	}
	if key, ok := strings.CutPrefix(member, "prop."); ok {
		obj, ok := props()
		if !ok {
			return ""
		}
		return obj[key]
	}
	return ""
}

// scoped gives the row's values for every grouped member, or ok false
// when the row is outside the question's scope. Filters are not applied
// here: they pick cells only after suppression, so a filter can never
// reveal a cell the breakdown hides.
func scoped(d *rollupDims, p *queryPlan, depth int) ([]string, bool) {
	var parsed map[string]string
	done, isObj := false, false
	props := func() (map[string]string, bool) {
		if !done {
			done = true
			parsed, isObj = parseRowProps(d.props)
		}
		return parsed, isObj
	}
	for m, v := range p.scope {
		if valueOf(d, m, props, depth) != v {
			return nil, false
		}
	}
	out := make([]string, len(p.members))
	for i, m := range p.members {
		out[i] = valueOf(d, m, props, depth)
	}
	return out, true
}

// parseRowProps reads stored props as JSON.parse would: an object's keys
// with their values as dimension values (strings as they are, null as
// "", others as JSON), or false when the text is not a JSON object.
func parseRowProps(props string) (map[string]string, bool) {
	if props == "" {
		return nil, false
	}
	t := strings.TrimSpace(props)
	if !strings.HasPrefix(t, "{") {
		return nil, false
	}
	obj, _ := parseDayProps(props)
	return obj, true
}

// moduleLines (spec "Day-cells"): when cells group by name, the names of
// one module that share every other value form a line.
func moduleLines(cells []*suppressCell, p *queryPlan, depth int) [][]int {
	at := indexOf(p.members, "name")
	if at < 0 {
		return nil
	}
	g := newGroups()
	for i, c := range cells {
		name := c.values[at]
		if name == "" {
			continue
		}
		key := make([]string, len(c.values))
		for j, v := range c.values {
			if j == at {
				key[j] = moduleOf(name, depth)
			} else {
				key[j] = v
			}
		}
		g.add(joinNUL(key), i)
	}
	var out [][]int
	for _, line := range g.lists() {
		if len(line) > 1 {
			out = append(out, line)
		}
	}
	return out
}

// selector picks the question's values from member values if the filters
// match.
func selector(p *queryPlan) func([]string) ([]string, bool) {
	type f struct {
		at int
		v  string
	}
	var filters []f
	for m, v := range p.filters {
		filters = append(filters, f{indexOf(p.members, m), v})
	}
	dims := make([]int, len(p.columns))
	for i, m := range p.columns {
		dims[i] = indexOf(p.members, m)
	}
	return func(values []string) ([]string, bool) {
		for _, x := range filters {
			if values[x.at] != x.v {
				return nil, false
			}
		}
		out := make([]string, len(dims))
		for i, at := range dims {
			if at >= 0 {
				out[i] = values[at]
			}
		}
		return out, true
	}
}

func cellOf(p *queryPlan, values []string, bucket string) Cell {
	c := make(Cell, 0, len(p.dimensions)+1+len(p.metrics))
	for i, d := range p.dimensions {
		c = append(c, Field{d, values[i]})
	}
	if bucket != "" {
		c = append(c, Field{"bucket", bucket})
	}
	return c
}

// withMetrics copies a cell and adds metric values (nil for suppressed).
func withMetrics(c Cell, metrics []string, value func(m string) any) Cell {
	out := append(make(Cell, 0, len(c)+len(metrics)), c...)
	for _, m := range metrics {
		out = append(out, Field{m, value(m)})
	}
	return out
}

func isoMS(ms int64) string {
	return strings.Replace(time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z"), ".000Z", "Z", 1)
}

func bucketValues(c Cell, p *queryPlan) []string {
	out := []string{cellString(c, "bucket")}
	for _, d := range p.dimensions {
		out = append(out, cellString(c, d))
	}
	return out
}

func sortBody(b *answerBody, p *queryPlan) {
	sort.SliceStable(b.rows, func(i, j int) bool {
		return compareMembers(bucketValues(b.rows[i], p), bucketValues(b.rows[j], p)) < 0
	})
	sort.SliceStable(b.suppressed, func(i, j int) bool {
		return compareMembers(bucketValues(b.suppressed[i].Cell, p), bucketValues(b.suppressed[j].Cell, p)) < 0
	})
	sort.SliceStable(b.partial, func(i, j int) bool {
		return compareMembers(bucketValues(b.partial[i].Cell, p), bucketValues(b.partial[j].Cell, p)) < 0
	})
}

// qCell is a day-cell (or an hour cell): one day, one combination of member values.
type qCell struct {
	suppressCell
	day, key string
}

// withoutPerson says whether a day-cell has no person behind it: it
// groups by name, its name is declared without a person, and it counts
// no visitor.
func (z *Zaehlwerk) withoutPerson(p *queryPlan) func(*qCell) bool {
	at := indexOf(p.members, "name")
	if at < 0 || len(z.noPerson) == 0 {
		return func(*qCell) bool { return false }
	}
	return func(c *qCell) bool { return z.noPerson[c.values[at]] && c.visitorCount() == 0 }
}

// dayCells reads the day-cells of every grouped member and suppresses
// them per day.
func (z *Zaehlwerk) dayCells(ctx context.Context, p *queryPlan) ([]*qCell, map[*qCell]string, map[*qCell]bool, error) {
	first, last := p.days[0], p.days[len(p.days)-1]
	pre := z.store.prefix
	rows, err := z.store.db.Query(ctx,
		"SELECT day, kind, name, props, referrer_host, country, device, events, visitors FROM "+pre+"rollup_day WHERE app = ? AND grouping = ? AND day >= ? AND day <= ?",
		z.r.app, strings.Join(p.members, ","), first, last)
	if err != nil {
		return nil, nil, nil, err
	}
	days := newGroups()
	var all []*qCell
	for _, r := range rows {
		d := dimsOf(r)
		values, ok := scoped(&d, p, 0)
		if !ok {
			continue
		}
		c := &qCell{day: rowString(r["day"]), key: joinNUL(values)}
		c.values = values
		c.events = toInt64(r["events"])
		if r["visitors"] != nil {
			v := toInt64(r["visitors"])
			c.visitors = &v
		}
		days.add(c.day, len(all))
		all = append(all, c)
	}
	hidden := map[*qCell]string{}
	exempt := map[*qCell]bool{}
	depth := z.depth()
	noPerson := z.withoutPerson(p)
	var ordered []*qCell
	for _, idx := range days.lists() {
		cells := make([]*qCell, len(idx))
		plain := make([]*suppressCell, len(idx))
		free := map[int]bool{}
		for i, n := range idx {
			cells[i] = all[n]
			plain[i] = &all[n].suppressCell
			if noPerson(cells[i]) {
				free[i] = true
				exempt[cells[i]] = true
			}
		}
		for i, reason := range suppressBucket(plain, z.r.k, nil, moduleLines(plain, p, depth), free) {
			hidden[cells[i]] = reason
		}
		ordered = append(ordered, cells...)
	}
	return ordered, hidden, exempt, nil
}

func (z *Zaehlwerk) answerDays(ctx context.Context, p *queryPlan) (*answerBody, error) {
	cells, hidden, _, err := z.dayCells(ctx, p)
	if err != nil {
		return nil, err
	}
	sel := selector(p)
	perDay := p.granularity == "day"
	type group struct {
		values []string
		cells  []*qCell
	}
	order := newGroups()
	groups := map[string]*group{}
	for _, c := range cells {
		values, ok := sel(c.values)
		if !ok {
			continue
		}
		k := joinNUL(values)
		if perDay {
			k = c.day + "\x00" + k
		} else {
			k = "\x00" + k
		}
		g, ok := groups[k]
		if !ok {
			g = &group{values: values}
			groups[k] = g
			order.add(k, 0)
		}
		g.cells = append(g.cells, c)
	}
	b := &answerBody{rows: []Cell{}, suppressed: []SuppressedCell{}, partial: []PartialCell{}}
	for _, k := range order.order {
		g := groups[k]
		bucket := ""
		if perDay {
			bucket = g.cells[0].day + "T00:00:00Z"
		}
		cell := cellOf(p, g.values, bucket)
		var kept []*qCell
		below := false
		for _, c := range g.cells {
			r, h := hidden[c]
			if !h {
				kept = append(kept, c)
			} else if r == "below_k" {
				below = true
			}
		}
		if len(kept) == 0 {
			reason := "complementary"
			if below {
				reason = "below_k"
			}
			b.suppressed = append(b.suppressed, SuppressedCell{cell, reason})
			b.rows = append(b.rows, withMetrics(cell, p.metrics, func(string) any { return nil }))
			continue
		}
		if len(kept) < len(g.cells) {
			b.partial = append(b.partial, PartialCell{cell})
		}
		var visitors, events int64
		for _, c := range kept {
			visitors += c.visitorCount()
			events += c.events
		}
		b.rows = append(b.rows, withMetrics(cell, p.metrics, func(m string) any {
			if m == "events" {
				return events
			}
			return visitors
		}))
	}
	sortBody(b, p)
	return b, nil
}

func (z *Zaehlwerk) answerHours(ctx context.Context, p *queryPlan) (*answerBody, error) {
	first := dayStart(p.days[0])
	end := first + int64(len(p.days))*dayMSQuery
	pre := z.store.prefix
	rows, err := z.store.db.Query(ctx,
		"SELECT bucket, kind, name, props, referrer_host, country, device, events FROM "+pre+"rollup_hour WHERE app = ? AND bucket >= ? AND bucket < ?",
		z.r.app, first, end)
	if err != nil {
		return nil, err
	}
	depth := z.depth()
	// Sum the hourly rows into hour cells of every grouped member.
	type hour struct {
		order []string
		cells map[string]*qCell
	}
	var hourOrder []int64
	hours := map[int64]*hour{}
	for _, r := range rows {
		d := dimsOf(r)
		values, ok := scoped(&d, p, depth)
		if !ok {
			continue
		}
		key := joinNUL(values)
		bucket := toInt64(r["bucket"])
		h, ok := hours[bucket]
		if !ok {
			h = &hour{cells: map[string]*qCell{}}
			hours[bucket] = h
			hourOrder = append(hourOrder, bucket)
		}
		if c, ok := h.cells[key]; ok {
			c.events += toInt64(r["events"])
			continue
		}
		c := &qCell{day: isoMS(bucket)[:10], key: key}
		c.values = values
		c.events = toInt64(r["events"])
		h.cells[key] = c
		h.order = append(h.order, key)
	}

	suppressing := z.r.k > 1
	// The reason of each day-cell; "" when it is shown.
	dayReason := map[string]string{}
	dayExempt := map[string]bool{}
	if suppressing {
		cells, hidden, exempt, err := z.dayCells(ctx, p)
		if err != nil {
			return nil, err
		}
		for _, c := range cells {
			dayReason[c.day+"\x00"+c.key] = hidden[c]
			if exempt[c] {
				dayExempt[c.day+"\x00"+c.key] = true
			}
		}
	}

	sel := selector(p)
	b := &answerBody{rows: []Cell{}, suppressed: []SuppressedCell{}, partial: []PartialCell{}}
	for _, bucket := range hourOrder {
		h := hours[bucket]
		cells := make([]*suppressCell, len(h.order))
		full := make([]*qCell, len(h.order))
		for i, k := range h.order {
			full[i] = h.cells[k]
			cells[i] = &full[i].suppressCell
		}
		hidden := map[int]string{}
		if suppressing {
			initial := map[int]string{}
			free := map[int]bool{}
			for i, c := range full {
				// A day-cell that is missing (day not closed yet) counts as empty.
				reason, ok := dayReason[c.day+"\x00"+c.key]
				switch {
				case !ok:
					initial[i] = "below_k"
				case reason != "":
					initial[i] = reason
				}
				if dayExempt[c.day+"\x00"+c.key] {
					free[i] = true
				}
			}
			hidden = suppressBucket(cells, z.r.k, initial, moduleLines(cells, p, depth), free)
		}
		for i, c := range full {
			values, ok := sel(c.values)
			if !ok {
				continue
			}
			cell := cellOf(p, values, isoMS(bucket))
			reason, h := hidden[i]
			if h {
				b.suppressed = append(b.suppressed, SuppressedCell{cell, reason})
			}
			events := c.events
			b.rows = append(b.rows, withMetrics(cell, []string{"events"}, func(string) any {
				if h {
					return nil
				}
				return events
			}))
		}
	}
	sortBody(b, p)
	return b, nil
}
