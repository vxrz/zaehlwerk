package zaehlwerk

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// This file is the HTTP API (spec "Query layer and API"): meta, stats and
// the access log, the dashboard's files and the collector, as one
// http.Handler. It is a port of ts/packages/zaehlwerk/src/core/http.ts and
// answers the same status, body and headers.

const (
	defaultLimit = 100
	maxLimit     = 1000
	maxSafeInt   = 9007199254740991
)

var (
	datePattern  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	lastPeriod   = regexp.MustCompile(`^(\d{1,6})d$`)
	rangePeriod  = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$`)
	csvFormula   = regexp.MustCompile(`^[=+\-@\t\r]`)
	csvNeedQuote = regexp.MustCompile(`[",\r\n]`)
	accessOrder  = []string{"at", "actor", "action", "outcome", "question"}
	outcomes     = []string{"answered", "not_allowed_by_profile", "invalid_question"}
	statsParams  = []string{"metrics", "dimension", "granularity", "period", "from", "to"}
)

// protoNames are the properties every JavaScript object has: a filter on a
// dimension of that name is "given more than once" in the TypeScript SDK.
var protoNames = map[string]bool{
	"constructor": true, "__defineGetter__": true, "__defineSetter__": true, "hasOwnProperty": true,
	"__lookupGetter__": true, "__lookupSetter__": true, "isPrototypeOf": true, "propertyIsEnumerable": true,
	"toString": true, "valueOf": true, "__proto__": true, "toLocaleString": true,
}

type actorKey struct{}

// WithActor returns a context that names the actor the HTTP handler writes
// to the access log for requests carrying it: put it on the request with
// r.WithContext. Without it the actor is what Config.Identify returns,
// else "anonymous".
func WithActor(ctx context.Context, actor string) context.Context {
	return context.WithValue(ctx, actorKey{}, actor)
}

// badRequest is a malformed request: answered 400 invalid_question.
type badRequest string

func (e badRequest) Error() string { return string(e) }

func bad400(format string, a ...any) badRequest { return badRequest(fmt.Sprintf(format, a...)) }

type httpHandler struct {
	z      *Zaehlwerk
	prefix string
	paths  map[string]string
	dash   *dashboard
	coll   *collector
}

// Handler is the HTTP API, the collector (when Config.Collector is set)
// and the dashboard, as one http.Handler. Mount it so that it sees the full
// request path: it serves BasePath and below (default /zw), with no
// http.StripPrefix. Paths are matched exactly: a trailing slash, a double
// slash, a dot segment and an escaped slash are 404. The same handler is
// returned on every call, and it is safe for concurrent use.
//
// Authorization is checked before anything is read or validated: with
// Config.Authorize nil, or answering false, the API answers 403. The
// dashboard page and the collector never ask it.
func (z *Zaehlwerk) Handler() http.Handler {
	z.handlerOnce.Do(func() {
		h := &httpHandler{z: z, prefix: z.r.basePath, paths: map[string]string{}}
		if h.prefix == "/" {
			h.prefix = ""
		}
		for _, e := range []string{"meta", "stats", "access-log"} {
			h.paths[h.prefix+"/api/v1/"+e] = e
		}
		h.dash = newDashboard(z.r.basePath, z.cfg.Dashboard)
		if z.r.collector != nil {
			h.coll = newCollector(z, z.r.collector)
		}
		z.handler = h
	})
	return z.handler
}

func writeJSON(w http.ResponseWriter, status int, body string) {
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, body)
}

func (h *httpHandler) unavailable(w http.ResponseWriter) {
	writeJSON(w, http.StatusServiceUnavailable, `{"error":"unavailable"}`)
}

// internal answers an error nobody should see the detail of: 503 once the
// instance is closed, else 500.
func (h *httpHandler) internal(w http.ResponseWriter) {
	if h.z.closedErr() != nil {
		h.unavailable(w)
		return
	}
	writeJSON(w, http.StatusInternalServerError, `{"error":"internal"}`)
}

func (h *httpHandler) methodNotAllowed(w http.ResponseWriter) {
	w.Header().Set("Allow", "GET")
	writeJSON(w, http.StatusMethodNotAllowed, `{"error":"method_not_allowed"}`)
}

func (h *httpHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil {
			if rec == http.ErrAbortHandler {
				panic(rec)
			}
			h.internal(w)
		}
	}()
	z := h.z
	// The escaped path, as it came: nothing is decoded or cleaned, so
	// "..", "%2F", "//" and a trailing slash match no path.
	path := r.URL.EscapedPath()
	if h.coll != nil && path == h.prefix+"/collect" {
		if z.closedErr() != nil {
			h.unavailable(w)
			return
		}
		if err := z.begin(); err != nil {
			h.internal(w)
			return
		}
		h.coll.serve(w, r)
		return
	}
	if file, ok := h.dash.paths[path]; ok {
		if r.Method != http.MethodGet {
			h.methodNotAllowed(w)
			return
		}
		if z.closedErr() != nil {
			h.unavailable(w)
			return
		}
		h.dash.serve(w, r, file)
		return
	}
	endpoint, ok := h.paths[path]
	if !ok {
		writeJSON(w, http.StatusNotFound, `{"error":"not_found"}`)
		return
	}
	if r.Method != http.MethodGet {
		h.methodNotAllowed(w)
		return
	}
	if z.closedErr() != nil {
		h.unavailable(w)
		return
	}
	allowed := false
	if endpoint == "access-log" {
		allowed = h.can(r, ActionAudit) || h.can(r, ActionAdmin)
	} else {
		allowed = h.can(r, ActionView)
	}
	if !allowed {
		writeJSON(w, http.StatusForbidden, `{"error":"forbidden"}`)
		return
	}
	if err := z.begin(); err != nil {
		h.internal(w)
		return
	}
	var err error
	switch endpoint {
	case "meta":
		err = h.meta(w, r)
	case "stats":
		err = h.stats(w, r)
	default:
		err = h.accessLog(w, r)
	}
	var br badRequest
	switch {
	case errors.As(err, &br):
		writeJSON(w, http.StatusBadRequest, `{"error":"invalid_question","message":`+jsString(string(br))+`}`)
	case err != nil:
		h.internal(w)
	}
}

// can asks Authorize; a panic reaches ServeHTTP, which answers 500.
func (h *httpHandler) can(r *http.Request, action Action) bool {
	return h.z.cfg.Authorize != nil && h.z.cfg.Authorize(r, action)
}

func (h *httpHandler) actor(r *http.Request) string {
	if a, _ := r.Context().Value(actorKey{}).(string); a != "" {
		return a
	}
	if h.z.cfg.Identify != nil {
		if id := h.z.cfg.Identify(r); id != "" {
			return id
		}
	}
	return "anonymous"
}

func jsonList(items []string) string {
	parts := make([]string, len(items))
	for i, s := range items {
		parts[i] = jsString(s)
	}
	return "[" + strings.Join(parts, ",") + "]"
}

func jsonBool(b bool) string { return strconv.FormatBool(b) }

func (h *httpHandler) meta(w http.ResponseWriter, r *http.Request) error {
	z := h.z
	p := z.r.profile
	status, err := z.Status(r.Context())
	if err != nil {
		return err
	}
	rejected, _, err := z.store.getMeta(r.Context(), "collector_rejected/"+z.r.app)
	if err != nil {
		return err
	}
	rejectedN, _ := strconv.ParseInt(rejected, 10, 64)
	hour := p.TimeResolution == "hour" && p.Rollups.Hour.Enabled
	ret := z.cfg.Retention
	var raw string
	switch {
	case ret.RawDays != nil:
		raw = strconv.Itoa(*ret.RawDays)
	case p.RawRetention.DayClose:
		raw = `"day_close"`
	default:
		raw = strconv.Itoa(p.RawRetention.Days)
	}
	months := func(v *int, def int) string {
		if v != nil {
			return strconv.Itoa(*v)
		}
		return strconv.Itoa(def)
	}
	hourMonths := "null"
	granularities := `["day"]`
	if hour {
		hourMonths = months(ret.RollupHourMonths, p.Rollups.Hour.RetentionMonths)
		granularities = `["day","hour"]`
	}
	lastClose := "null"
	if status.LastDayClose != nil {
		lastClose = jsString(*status.LastDayClose)
	}
	var routes []string
	if c := z.r.collector; c != nil {
		routes = c.Routes
	}
	seen := map[string]bool{}
	var events []string
	for name := range z.r.props {
		seen[name] = true
		events = append(events, name)
	}
	for _, name := range z.r.events {
		if !seen[name] {
			seen[name] = true
			events = append(events, name)
		}
	}
	sort.Slice(events, func(i, j int) bool { return lessUTF16(events[i], events[j]) })
	admin, audit := h.can(r, ActionAdmin), h.can(r, ActionAudit)
	body := `{"profile":` + jsString(z.r.profileName) +
		`,"app":` + jsString(z.r.app) +
		`,"metrics":["events","visitors","visitor_days"]` +
		`,"dimensions":` + jsonList(z.Dimensions()) +
		`,"modules":{"depth":` + strconv.Itoa(z.depth()) + `}` +
		`,"granularities":` + granularities +
		`,"k":` + strconv.Itoa(z.K()) +
		`,"max_period_days":` + strconv.Itoa(z.r.maxPeriod) +
		`,"retention":{"raw_days":` + raw +
		`,"rollup_hour_months":` + hourMonths +
		`,"rollup_day_months":` + months(ret.RollupDayMonths, p.Rollups.Day.RetentionMonths) + `}` +
		`,"last_day_close":` + lastClose +
		`,"day_close_overdue":` + jsonBool(status.DayCloseOverdue) +
		`,"rights":{"view":true,"admin":` + jsonBool(admin) + `,"audit":` + jsonBool(audit) + `}` +
		`,"access_log":` + jsonBool(z.r.accessLog) +
		`,"access_log_exportable":` + jsonBool(z.r.accessLog && p.AccessLog.Exportable) +
		`,"collector":` + jsonBool(z.r.collector != nil) +
		`,"collector_rejected":` + strconv.FormatInt(rejectedN, 10) +
		`,"routes":` + jsonList(routes) +
		`,"events":` + jsonList(events) + `}`
	writeJSON(w, http.StatusOK, body)
	return nil
}

// params is a parsed query string.
type params []queryPair

func (p params) get(key string) (string, bool) {
	for _, kv := range p {
		if kv.key == key {
			return kv.value, true
		}
	}
	return "", false
}

func (p params) getAll(key string) []string {
	var out []string
	for _, kv := range p {
		if kv.key == key {
			out = append(out, kv.value)
		}
	}
	return out
}

// single wants each parameter at most once and none unknown (filter.*
// aside); dimension and metrics may repeat.
func (p params) single(allowed []string) error {
	seen := map[string]bool{}
	for _, kv := range p {
		if !contains(allowed, kv.key) && !strings.HasPrefix(kv.key, "filter.") {
			return bad400("unknown parameter %s", kv.key)
		}
		if seen[kv.key] && kv.key != "dimension" && kv.key != "metrics" {
			return bad400("%s is given more than once", kv.key)
		}
		seen[kv.key] = true
	}
	return nil
}

// list reads a repeatable, comma-separated parameter.
func (p params) list(key string) ([]string, error) {
	var out []string
	for _, v := range p.getAll(key) {
		for _, s := range strings.Split(v, ",") {
			s = jsTrim(s)
			if s == "" {
				return nil, bad400("%s has an empty value", key)
			}
			out = append(out, s)
		}
	}
	return out, nil
}

// jsISO is Date.prototype.toISOString.
func jsISO(ms int64) string {
	t := time.UnixMilli(ms).UTC()
	y := t.Year()
	var year string
	switch {
	case y < 0:
		year = fmt.Sprintf("-%06d", -y)
	case y > 9999:
		year = fmt.Sprintf("+%06d", y)
	default:
		year = fmt.Sprintf("%04d", y)
	}
	return year + t.Format("-01-02T15:04:05.000Z")
}

// jsDay is toISOString().slice(0, 10).
func jsDay(ms int64) string { return jsISO(ms)[:10] }

// realDay reads YYYY-MM-DD as a day that exists, in ms UTC.
func realDay(d string) (int64, error) {
	if datePattern.MatchString(d) {
		y, _ := strconv.Atoi(d[:4])
		m, _ := strconv.Atoi(d[5:7])
		day, _ := strconv.Atoi(d[8:])
		t := time.Date(y, time.Month(m), day, 0, 0, 0, 0, time.UTC)
		if t.Year() == y && int(t.Month()) == m && t.Day() == day {
			return t.UnixMilli(), nil
		}
	}
	return 0, bad400("%s is not a date, expected YYYY-MM-DD", d)
}

func (p params) period(now int64, limit int) (from, to string, err error) {
	ps, hasP := p.get("period")
	f, hasFrom := p.get("from")
	t, hasTo := p.get("to")
	if !hasP == (!hasFrom && !hasTo) {
		return "", "", bad400("give either period, or from and to")
	}
	if hasP {
		if m := lastPeriod.FindStringSubmatch(ps); m != nil {
			n, _ := strconv.ParseInt(m[1], 10, 64)
			if n < 1 {
				return "", "", bad400("period must cover at least one day")
			}
			today := floorDiv(now, dayMS) * dayMS
			from, to = jsDay(today-n*dayMS), jsDay(today-dayMS)
		} else if m := rangePeriod.FindStringSubmatch(ps); m != nil {
			from, to = m[1], m[2]
		} else {
			return "", "", bad400("period must be <N>d or <from>..<to>")
		}
	} else {
		if !hasFrom || !hasTo {
			return "", "", bad400("from and to go together")
		}
		from, to = f, t
	}
	toMS, err := realDay(to)
	if err != nil {
		return "", "", err
	}
	fromMS, err := realDay(from)
	if err != nil {
		return "", "", err
	}
	if span := (toMS-fromMS)/dayMS + 1; span > int64(limit) {
		return "", "", bad400("the period covers %d days; the longest allowed is %d (maxPeriodDays)", span, limit)
	}
	return from, to, nil
}

// toQuestion maps the query string of /stats onto a question. It writes
// the question as the JSON a client would have sent, in the order the
// TypeScript SDK builds it, and decodes that, so that the checks and the
// access log see it exactly as they see a decoded question there.
func toQuestion(raw string, now int64, limit int) (Question, error) {
	p := params(parseQuery(raw))
	if err := p.single(statsParams); err != nil {
		return Question{}, err
	}
	metrics, err := p.list("metrics")
	if err != nil {
		return Question{}, err
	}
	if len(metrics) == 0 {
		return Question{}, bad400("metrics is required")
	}
	from, to, err := p.period(now, limit)
	if err != nil {
		return Question{}, err
	}
	var b strings.Builder
	b.WriteString(`{"metrics":` + jsonList(metrics) + `,"period":{"from":` + jsString(from) + `,"to":` + jsString(to) + `}`)
	dimensions, err := p.list("dimension")
	if err != nil {
		return Question{}, err
	}
	if len(dimensions) > 0 {
		b.WriteString(`,"dimensions":` + jsonList(dimensions))
	}
	if g, ok := p.get("granularity"); ok {
		b.WriteString(`,"granularity":` + jsString(g))
	}
	filters := map[string]bool{}
	var parts []string
	for _, kv := range p {
		if !strings.HasPrefix(kv.key, "filter.") {
			continue
		}
		dimension := strings.TrimPrefix(kv.key, "filter.")
		if dimension == "" || kv.value == "" {
			return Question{}, bad400("%s needs a dimension and a value", kv.key)
		}
		if filters[dimension] || protoNames[dimension] {
			return Question{}, bad400("%s is given more than once", kv.key)
		}
		filters[dimension] = true
		parts = append(parts, jsString(dimension)+":["+jsString(kv.value)+"]")
	}
	if len(parts) > 0 {
		b.WriteString(`,"filters":{` + strings.Join(parts, ",") + `}`)
	}
	b.WriteString("}")
	var q Question
	if err := q.UnmarshalJSON([]byte(b.String())); err != nil {
		return Question{}, err
	}
	return q, nil
}

func (h *httpHandler) stats(w http.ResponseWriter, r *http.Request) error {
	z := h.z
	q, err := toQuestion(r.URL.RawQuery, z.now(), z.r.maxPeriod)
	if err != nil {
		return err
	}
	a, err := z.Ask(r.Context(), h.actor(r), q)
	var ref *Refusal
	switch {
	case errors.As(err, &ref):
		status := http.StatusForbidden
		if ref.Code == "invalid_question" {
			status = http.StatusBadRequest
		}
		writeJSON(w, status, `{"error":`+jsString(ref.Code)+`,"message":`+jsString(ref.Detail)+`}`)
		return nil
	case err != nil:
		return err
	}
	body, err := jsJSON(a, false)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, body)
	return nil
}

// numberParam reads an integer parameter from min to max, or 0 when it is
// not given.
func (p params) numberParam(key string, min, max int64) (int64, error) {
	v, ok := p.get(key)
	if !ok {
		return 0, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if len(v) < 1 || len(v) > 15 || strings.Trim(v, "0123456789") != "" || err != nil || n < min || n > max {
		return 0, bad400("%s must be an integer from %d to %d", key, min, max)
	}
	return n, nil
}

// csvCell is an RFC 4180 cell; a leading = + - @ tab or CR is defused
// against formulas.
func csvCell(value string) string {
	safe := value
	if csvFormula.MatchString(value) {
		safe = "'" + value
	}
	if csvNeedQuote.MatchString(safe) {
		return `"` + strings.ReplaceAll(safe, `"`, `""`) + `"`
	}
	return safe
}

func (h *httpHandler) accessLog(w http.ResponseWriter, r *http.Request) error {
	z := h.z
	p := params(parseQuery(r.URL.RawQuery))
	if err := p.single([]string{"limit", "before", "format", "actor", "outcome"}); err != nil {
		return err
	}
	format, ok := p.get("format")
	if !ok {
		format = "json"
	}
	if format != "json" && format != "csv" {
		return bad400("format must be json or csv")
	}
	limit, err := p.numberParam("limit", 1, maxLimit)
	if err != nil {
		return err
	}
	if limit == 0 {
		limit = defaultLimit
	}
	before, err := p.numberParam("before", 1, maxSafeInt)
	if err != nil {
		return err
	}
	actorFilter, hasActor := p.get("actor")
	if hasActor && actorFilter == "" {
		return bad400("actor must not be empty")
	}
	outcome, hasOutcome := p.get("outcome")
	if hasOutcome && !contains(outcomes, outcome) {
		return bad400("outcome must be one of %s", strings.Join(outcomes, ", "))
	}
	actor := h.actor(r)
	read := AccessRead{Format: format, Limit: int(limit), Before: before, Actor: actorFilter, Outcome: outcome}
	refused := ""
	switch {
	case !z.r.accessLog:
		refused = "the access log is off"
	case format == "csv" && !z.r.profile.AccessLog.Exportable:
		refused = "the profile does not offer the access-log export"
	}
	if refused != "" {
		// Refused reads are handed to OnAccess (and logged, when the log is
		// on) like refused questions.
		if err := z.recordRead(r.Context(), actor, read, "not_allowed_by_profile"); err != nil {
			return err
		}
		writeJSON(w, http.StatusForbidden, `{"error":"not_allowed_by_profile","message":`+jsString(refused)+`}`)
		return nil
	}
	if err := z.recordRead(r.Context(), actor, read, "answered"); err != nil {
		return err
	}
	rows, err := z.store.readAccess(r.Context(), z.r.app, int(limit)+1, before, actorFilter, outcome)
	if err != nil {
		return err
	}
	page := rows
	if len(page) > int(limit) {
		page = page[:limit]
	}
	next := ""
	if len(rows) > int(limit) {
		next = strconv.FormatInt(page[len(page)-1].id, 10)
	}
	if format == "json" {
		entries := make([]string, len(page))
		for i, e := range page {
			result := "null"
			if e.outcome != nil {
				result = jsString(*e.outcome)
			}
			entries[i] = `{"at":` + jsString(jsISO(e.at)) + `,"actor":` + jsString(e.actor) + `,"action":` + jsString(e.action) +
				`,"outcome":` + result + `,"question":` + jsString(e.question) + `}`
		}
		nextJSON := "null"
		if next != "" {
			nextJSON = jsString(next)
		}
		writeJSON(w, http.StatusOK, `{"entries":[`+strings.Join(entries, ",")+`],"next":`+nextJSON+`}`)
		return nil
	}
	lines := []string{strings.Join(accessOrder, ",")}
	for _, e := range page {
		cells := []string{jsISO(e.at), e.actor, e.action, "", e.question}
		if e.outcome != nil {
			cells[3] = *e.outcome
		}
		for i := range cells {
			cells[i] = csvCell(cells[i])
		}
		lines = append(lines, strings.Join(cells, ","))
	}
	hd := w.Header()
	hd.Set("Content-Type", "text/csv; charset=utf-8")
	hd.Set("Content-Disposition", `attachment; filename="zaehlwerk-access-log.csv"`)
	hd.Set("Cache-Control", "no-store")
	if next != "" {
		hd.Set("X-Zaehlwerk-Next", next)
	}
	_, _ = io.WriteString(w, strings.Join(lines, "\r\n")+"\r\n")
	return nil
}
