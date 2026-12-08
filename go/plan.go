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
//
// A Question decoded from JSON (UnmarshalJSON) is read as TypeScript
// reads the same text: its filters are checked in the order JavaScript
// lists the object's keys (array indexes such as "7" first, ascending,
// then the rest as written), values of the wrong type are refused with
// the same refusal, and the access log records the question as asked.
// A Question built in Go has no key order: its filters are checked in
// byte order of the dimension (array indexes first), and the access log
// records the fields that are set, leaving out nil lists and maps and
// an empty Granularity. Changing a decoded Question's fields makes it
// one built in Go.
type Question struct {
	Metrics    []string `json:"metrics"`
	Dimensions []string `json:"dimensions,omitempty"`
	// Filters maps a dimension to a list holding exactly one value.
	Filters map[string][]string `json:"filters,omitempty"`
	// Period holds inclusive UTC dates, YYYY-MM-DD.
	Period Period `json:"period"`
	// Granularity is "", "hour" or "day".
	Granularity string `json:"granularity,omitempty"`

	// asked is set by UnmarshalJSON (see question.go).
	asked *askedQuestion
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
	v := q.view()
	if v.notObject {
		return nil, invalid("a question must be an object")
	}
	if len(v.metrics) == 0 {
		return nil, invalid("metrics must be a non-empty list")
	}
	var metrics []string
	for _, m := range dedupValues(v.metrics) {
		if !m.isString || (m.s != "events" && m.s != "visitors" && m.s != "visitor_days") {
			return nil, invalid("unknown metric " + m.describe())
		}
		metrics = append(metrics, m.s)
	}
	if v.dimsNotList {
		return nil, invalid("dimensions must be a list")
	}
	var dimensions []string
	for _, d := range dedupValues(v.dims) {
		if !d.isString {
			return nil, invalid("a dimension must be a string")
		}
		if ref := checkDimension(d.s, r); ref != nil {
			return nil, ref
		}
		dimensions = append(dimensions, d.s)
	}
	if len(dimensions) > 2 {
		return nil, invalid("at most two dimensions")
	}
	g := ""
	if v.granularity != nil {
		if !v.granularity.isString || (v.granularity.s != "hour" && v.granularity.s != "day") {
			return nil, invalid("granularity must be hour or day")
		}
		g = v.granularity.s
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
	if !dayPattern.MatchString(v.from) || !dayPattern.MatchString(v.to) {
		return nil, invalid("period needs from and to as YYYY-MM-DD")
	}
	days, ref := dayList(v.from, v.to)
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
	if v.filtersNotObject {
		return nil, invalid("filters must map dimensions to values")
	}
	// Filters are checked in JavaScript object order of the question
	// (see Question), so which refusal a question with several bad
	// filters gets is the one TypeScript gives.
	for _, dim := range v.filterOrder {
		if ref := checkDimension(dim, r); ref != nil {
			return nil, ref
		}
		values := v.filters[dim]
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
		_, f := v.filters[d]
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

// dedupValues keeps the first of equal values, as a JavaScript Set does
// for strings, numbers, booleans and null.
func dedupValues(list []jsValue) []jsValue {
	seen := map[string]bool{}
	var out []jsValue
	for _, x := range list {
		key := "t" + x.text
		if x.isString {
			key = "s" + x.s
		}
		if !seen[key] {
			seen[key] = true
			out = append(out, x)
		}
	}
	return out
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
