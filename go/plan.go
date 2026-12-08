package zaehlwerk

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Question is a question as every consumer asks it (spec "Query layer
// and API"). Metrics are "events", "visitors" and "visitor_days";
// dimensions are "kind", "name", "route", "module", "referrer_host",
// "country", "device" and "prop.<key>" for an allow-listed prop.
type Question struct {
	Metrics    []string `json:"metrics"`
	Dimensions []string `json:"dimensions,omitempty"`
	// Filters maps a dimension to a list holding exactly one value.
	Filters map[string][]string `json:"filters,omitempty"`
	// Period holds inclusive UTC dates, YYYY-MM-DD.
	Period Period `json:"period"`
	// Granularity is "", "hour" or "day".
	Granularity string `json:"granularity,omitempty"`
}

// Period is an inclusive range of UTC days, YYYY-MM-DD.
type Period struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// Refusal is a question the query layer does not answer. Code is
// "not_allowed_by_profile" (the format allows it, the profile does not)
// or "invalid_question" (malformed). Ask returns it as its error.
type Refusal struct {
	Code   string `json:"error"`
	Detail string `json:"detail"`
}

func (r *Refusal) Error() string { return "zaehlwerk: " + r.Code + ": " + r.Detail }

func invalid(detail string) *Refusal { return &Refusal{"invalid_question", detail} }

func forbidden(detail string) *Refusal { return &Refusal{"not_allowed_by_profile", detail} }

var (
	baseDimensions = []string{"kind", "name", "route", "module", "referrer_host", "country", "device"}
	dayPattern     = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	// `.` in JavaScript does not match line terminators.
	propDimension = regexp.MustCompile("^prop\\.([^\n\r  ]+)$")
)

// queryPlan is a validated question.
type queryPlan struct {
	metrics []string
	// dimensions in the order asked; columns the member each reads.
	dimensions []string
	columns    []string
	// granularity is "", "hour" or "day".
	granularity string
	days        []string
	// members the day-cells group by, sorted in byte order.
	members []string
	// scope: rows outside it are not part of the breakdown (kind = view
	// for routes and modules).
	scope map[string]string
	// filters pick cells after suppression.
	filters map[string]string
}

type planRules struct {
	profile     Profile
	propKeys    map[string]bool
	country     bool
	moduleDepth int
}

func moduleMember(depth int) string { return "module." + strconv.Itoa(depth) }

func membersOf(dim string, depth int) []string {
	switch dim {
	case "route":
		return []string{"kind", "name"}
	case "module":
		return []string{"kind", moduleMember(depth)}
	}
	return []string{dim}
}

func columnOf(dim string, depth int) string {
	switch dim {
	case "route":
		return "name"
	case "module":
		return moduleMember(depth)
	}
	return dim
}

// allowedDimensions are the dimensions a question may use, in a fixed order.
func allowedDimensions(r planRules) []string {
	var out []string
	for _, d := range baseDimensions {
		switch d {
		case "referrer_host":
			if !r.profile.ReferrerHost {
				continue
			}
		case "country":
			if !(r.profile.Country.Allowed && r.country) {
				continue
			}
		}
		out = append(out, d)
	}
	keys := make([]string, 0, len(r.propKeys))
	for k := range r.propKeys {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return lessUTF16(keys[i], keys[j]) })
	for _, k := range keys {
		out = append(out, "prop."+k)
	}
	return out
}

func checkDimension(dim string, r planRules) *Refusal {
	if m := propDimension.FindStringSubmatch(dim); m != nil {
		if !r.propKeys[m[1]] {
			return forbidden(dim + " is not an allow-listed prop")
		}
		return nil
	}
	if !contains(baseDimensions, dim) {
		return invalid("unknown dimension " + dim)
	}
	if dim == "referrer_host" && !r.profile.ReferrerHost {
		return forbidden("the profile keeps no referrer")
	}
	if dim == "country" && !(r.profile.Country.Allowed && r.country) {
		return forbidden("country is not collected")
	}
	return nil
}

func dedup(list []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, s := range list {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

func dayList(from, to string) ([]string, *Refusal) {
	start, err1 := time.Parse("2006-01-02", from)
	end, err2 := time.Parse("2006-01-02", to)
	if err1 != nil || err2 != nil || start.After(end) {
		return nil, invalid("period.from must be a date on or before period.to")
	}
	var out []string
	for t := start; !t.After(end); t = t.AddDate(0, 0, 1) {
		out = append(out, t.Format("2006-01-02"))
	}
	return out, nil
}

// plan validates a question against the shape rules and the profile, in
// the order the TypeScript SDK checks them, so the same question gets the
// same refusal.
func plan(q Question, r planRules) (*queryPlan, *Refusal) {
	if len(q.Metrics) == 0 {
		return nil, invalid("metrics must be a non-empty list")
	}
	metrics := dedup(q.Metrics)
	for _, m := range metrics {
		if m != "events" && m != "visitors" && m != "visitor_days" {
			return nil, invalid("unknown metric " + jsString(m))
		}
	}
	dimensions := dedup(q.Dimensions)
	for _, d := range dimensions {
		if ref := checkDimension(d, r); ref != nil {
			return nil, ref
		}
	}
	if len(dimensions) > 2 {
		return nil, invalid("at most two dimensions")
	}
	g := q.Granularity
	if g != "" && g != "hour" && g != "day" {
		return nil, invalid("granularity must be hour or day")
	}
	if g == "hour" {
		if r.profile.TimeResolution != "hour" || !r.profile.Rollups.Hour.Enabled {
			return nil, forbidden("the profile answers per day at most")
		}
		for _, m := range metrics {
			if m != "events" {
				return nil, invalid("hour buckets answer events only")
			}
		}
	}
	if !dayPattern.MatchString(q.Period.From) || !dayPattern.MatchString(q.Period.To) {
		return nil, invalid("period needs from and to as YYYY-MM-DD")
	}
	days, ref := dayList(q.Period.From, q.Period.To)
	if ref != nil {
		return nil, ref
	}
	if contains(metrics, "visitors") && g != "day" && len(days) > 1 {
		return nil, invalid("visitors needs one-day buckets; use visitor_days")
	}

	p := &queryPlan{metrics: metrics, dimensions: dimensions, granularity: g, days: days,
		scope: map[string]string{}, filters: map[string]string{}}
	filter := func(m, v string) *Refusal {
		if old, ok := p.filters[m]; ok && old != v {
			return invalid("conflicting filters on " + m)
		}
		p.filters[m] = v
		return nil
	}
	depth := r.moduleDepth
	members := map[string]bool{}
	for _, d := range dimensions {
		for _, m := range membersOf(d, depth) {
			members[m] = true
		}
	}
	if contains(dimensions, "route") || contains(dimensions, "module") {
		p.scope["kind"] = "view"
	}
	// A map has no order: filters are checked in byte order of their
	// dimension, so which refusal a question with several bad filters
	// gets is stable.
	fdims := make([]string, 0, len(q.Filters))
	for d := range q.Filters {
		fdims = append(fdims, d)
	}
	sort.Strings(fdims)
	for _, dim := range fdims {
		if ref := checkDimension(dim, r); ref != nil {
			return nil, ref
		}
		values := q.Filters[dim]
		if len(values) != 1 {
			return nil, invalid(fmt.Sprintf("filter %s must hold exactly one value", dim))
		}
		value := values[0]
		var ref *Refusal
		switch dim {
		case "route":
			members["kind"], members["name"] = true, true
			p.scope["kind"] = "view"
			ref = filter("name", value)
		case "module":
			members["kind"], members[moduleMember(depth)] = true, true
			p.scope["kind"] = "view"
			ref = filter(moduleMember(depth), value)
		default:
			members[dim] = true
			ref = filter(dim, value)
		}
		if ref != nil {
			return nil, ref
		}
	}
	has := func(d string) bool {
		_, f := q.Filters[d]
		return contains(dimensions, d) || f
	}
	if has("route") && has("kind") {
		return nil, invalid("route already means kind = view; ask for one of them")
	}
	if has("module") && (has("route") || has("name") || has("kind")) {
		return nil, invalid("module already means kind = view and comes from the route; ask for one of them")
	}
	if len(members) > maxGrouped {
		return nil, invalid(fmt.Sprintf("a question may group by at most %d dimensions", maxGrouped))
	}
	for m := range members {
		p.members = append(p.members, m)
	}
	sort.Strings(p.members)
	for _, d := range dimensions {
		p.columns = append(p.columns, columnOf(d, depth))
	}
	return p, nil
}

// indexOf is the position of s in list, or -1.
func indexOf(list []string, s string) int {
	for i, x := range list {
		if x == s {
			return i
		}
	}
	return -1
}

// joinNUL joins values with U+0000, the separator of cell keys.
func joinNUL(values []string) string { return strings.Join(values, "\x00") }
