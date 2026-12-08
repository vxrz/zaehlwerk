package zaehlwerk

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode"
	"unicode/utf16"

	"github.com/vxrz/zaehlwerk/go/internal/assets"
)

// ProfileError is a profile field that is missing, of the wrong type or
// inconsistent. Path names the field the way the TypeScript SDK does, for
// example "profile.k.min" or "profiles.product.k.default".
type ProfileError struct {
	Path     string
	Expected string
}

func (e *ProfileError) Error() string {
	return fmt.Sprintf("profiles: %s must be %s", e.Path, e.Expected)
}

// RawRetention is how long raw events are kept: a number of days, or
// until day close.
type RawRetention struct {
	DayClose bool
	Days     int
}

// MarshalJSON writes the number of days, or "day_close".
func (r RawRetention) MarshalJSON() ([]byte, error) {
	if r.DayClose {
		return []byte(`"day_close"`), nil
	}
	return json.Marshal(r.Days)
}

// UnmarshalJSON reads a number of days, or "day_close".
func (r *RawRetention) UnmarshalJSON(b []byte) error {
	if string(b) == `"day_close"` {
		*r = RawRetention{DayClose: true}
		return nil
	}
	var d int
	if err := json.Unmarshal(b, &d); err != nil {
		return fmt.Errorf(`raw_retention must be a number of days or "day_close"`)
	}
	*r = RawRetention{Days: d}
	return nil
}

// Rollup is one kind of pre-aggregated figures.
type Rollup struct {
	Enabled         bool `json:"enabled"`
	RetentionMonths int  `json:"retention_months"`
}

// Profile is one privacy profile, as in spec/profiles.yaml. The string
// fields hold the spec's values: "ip_ua" and "user_id", "hour" and
// "day", "with_raw_events" and "until_day_close", "show" and "hide".
type Profile struct {
	For           string `json:"for"`
	DeviceStorage string `json:"device_storage"`
	Visitor       struct {
		Identity []string `json:"identity"`
		HashKept string   `json:"hash_kept"`
	} `json:"visitor"`
	ReferrerHost bool `json:"referrer_host"`
	UTMSource    bool `json:"utm_source"`
	Country      struct {
		Allowed bool `json:"allowed"`
		Default bool `json:"default"`
	} `json:"country"`
	TimeResolution string       `json:"time_resolution"`
	RawRetention   RawRetention `json:"raw_retention"`
	Rollups        struct {
		Hour Rollup `json:"hour"`
		Day  Rollup `json:"day"`
	} `json:"rollups"`
	K struct {
		Default int `json:"default"`
		Min     int `json:"min"`
	} `json:"k"`
	PerPersonViews bool `json:"per_person_views"`
	AccessLog      struct {
		Enabled    bool `json:"enabled"`
		Required   bool `json:"required"`
		Exportable bool `json:"exportable"`
	} `json:"access_log"`
	EventsWithoutPerson struct {
		Allowed bool `json:"allowed"`
	} `json:"events_without_person"`
	Collector struct {
		RoutesRequired bool `json:"routes_required"`
	} `json:"collector"`
	Query struct {
		SuppressedRows string `json:"suppressed_rows"`
	} `json:"query"`
}

// Profiles is the validated profiles document: the built-in profiles in
// file order, and the optional names that stand for them.
type Profiles struct {
	// IDs are the built-in profile ids in the order of the file.
	IDs []string
	// ByID holds the built-in profiles.
	ByID map[string]Profile
	// Aliases maps an alternative name to a built-in id.
	Aliases map[string]string
}

// Resolve returns the built-in id behind a name. A built-in id resolves
// to itself, an alias to the id it stands for.
func (p *Profiles) Resolve(name string) (string, bool) {
	if _, ok := p.ByID[name]; ok {
		return name, true
	}
	id, ok := p.Aliases[name]
	return id, ok
}

// names lists the ids followed by the aliases, as messages show them.
func (p *Profiles) names() []string {
	out := append([]string(nil), p.IDs...)
	keys := make([]string, 0, len(p.Aliases))
	for k := range p.Aliases {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return append(out, keys...)
}

type obj = map[string]any

// parseFail carries a ProfileError out of the checks below.
type parseFail struct{ err *ProfileError }

func fail(path, expected string) {
	panic(parseFail{&ProfileError{Path: path, Expected: expected}})
}

// protect runs f and returns the ProfileError it failed with.
func protect(f func()) (err error) {
	defer func() {
		if r := recover(); r != nil {
			pf, ok := r.(parseFail)
			if !ok {
				panic(r)
			}
			err = pf.err
		}
	}()
	f()
	return nil
}

func sortedKeys(o obj) []string {
	keys := make([]string, 0, len(o))
	for k := range o {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// only refuses keys a mapping does not know, so a typo cannot pass silently.
func only(o obj, allowed []string, path string) {
	for _, key := range sortedKeys(o) {
		known := false
		for _, a := range allowed {
			known = known || a == key
		}
		if !known {
			fail(path+"."+key, "a known field")
		}
	}
}

var profileFields = []string{
	"for", "device_storage", "visitor", "referrer_host", "utm_source",
	"country", "time_resolution", "raw_retention", "rollups", "k",
	"per_person_views", "access_log", "events_without_person", "collector",
	"query",
}

func asObj(v any, path string) obj {
	o, ok := v.(map[string]any)
	if !ok {
		fail(path, "a mapping")
	}
	return o
}

func asStr(v any, path string) string {
	s, ok := v.(string)
	if !ok {
		fail(path, "a string")
	}
	return s
}

func asBool(v any, path string) bool {
	b, ok := v.(bool)
	if !ok {
		fail(path, "a boolean")
	}
	return b
}

func asInt(v any, path string) int {
	f, ok := v.(float64)
	if !ok || f != math.Trunc(f) || f < 0 || f > 1<<53 {
		fail(path, "a non-negative integer")
	}
	return int(f)
}

func oneOf(v any, path string, allowed ...string) string {
	if s, ok := v.(string); ok {
		for _, a := range allowed {
			if a == s {
				return s
			}
		}
	}
	fail(path, "one of "+strings.Join(allowed, ", "))
	return ""
}

func asRollup(v any, path string) Rollup {
	o := asObj(v, path)
	return Rollup{
		Enabled:         asBool(o["enabled"], path+".enabled"),
		RetentionMonths: asInt(o["retention_months"], path+".retention_months"),
	}
}

func parseProfile(v any, p string) Profile {
	o := asObj(v, p)
	only(o, profileFields, p)
	visitor := asObj(o["visitor"], p+".visitor")
	identity, ok := visitor["identity"].([]any)
	if !ok {
		fail(p+".visitor.identity", "a list")
	}
	country := asObj(o["country"], p+".country")
	rollups := asObj(o["rollups"], p+".rollups")
	k := asObj(o["k"], p+".k")
	log := asObj(o["access_log"], p+".access_log")
	without := asObj(o["events_without_person"], p+".events_without_person")
	collector := asObj(o["collector"], p+".collector")
	query := asObj(o["query"], p+".query")

	var out Profile
	out.For = asStr(o["for"], p+".for")
	out.DeviceStorage = oneOf(o["device_storage"], p+".device_storage", "none")
	out.Visitor.Identity = make([]string, 0, len(identity))
	for i, s := range identity {
		out.Visitor.Identity = append(out.Visitor.Identity,
			oneOf(s, fmt.Sprintf("%s.visitor.identity[%d]", p, i), "user_id", "ip_ua"))
	}
	out.Visitor.HashKept = oneOf(visitor["hash_kept"], p+".visitor.hash_kept", "with_raw_events", "until_day_close")
	out.ReferrerHost = asBool(o["referrer_host"], p+".referrer_host")
	out.UTMSource = asBool(o["utm_source"], p+".utm_source")
	out.Country.Allowed = asBool(country["allowed"], p+".country.allowed")
	out.Country.Default = asBool(country["default"], p+".country.default")
	out.TimeResolution = oneOf(o["time_resolution"], p+".time_resolution", "hour", "day")
	if o["raw_retention"] == "day_close" {
		out.RawRetention = RawRetention{DayClose: true}
	} else {
		out.RawRetention = RawRetention{Days: asInt(o["raw_retention"], p+".raw_retention")}
	}
	out.Rollups.Hour = asRollup(rollups["hour"], p+".rollups.hour")
	out.Rollups.Day = asRollup(rollups["day"], p+".rollups.day")
	out.K.Default = asInt(k["default"], p+".k.default")
	out.K.Min = asInt(k["min"], p+".k.min")
	out.PerPersonViews = asBool(o["per_person_views"], p+".per_person_views")
	out.AccessLog.Enabled = asBool(log["enabled"], p+".access_log.enabled")
	out.AccessLog.Required = asBool(log["required"], p+".access_log.required")
	out.AccessLog.Exportable = asBool(log["exportable"], p+".access_log.exportable")
	out.EventsWithoutPerson.Allowed = asBool(without["allowed"], p+".events_without_person.allowed")
	out.Collector.RoutesRequired = asBool(collector["routes_required"], p+".collector.routes_required")
	out.Query.SuppressedRows = oneOf(query["suppressed_rows"], p+".query.suppressed_rows", "show", "hide")
	consistent(out, o, p)
	return out
}

// nestedFields are the keys each nested mapping of a profile knows.
var nestedFields = []struct {
	name string
	keys []string
}{
	{"visitor", []string{"identity", "hash_kept"}},
	{"country", []string{"allowed", "default"}},
	{"rollups", []string{"hour", "day"}},
	{"k", []string{"default", "min"}},
	{"access_log", []string{"enabled", "required", "exportable"}},
	{"events_without_person", []string{"allowed"}},
	{"collector", []string{"routes_required"}},
	{"query", []string{"suppressed_rows"}},
}

// consistent applies the rules every profile meets, built-in or custom
// (spec "Custom profiles"): the technical guarantees, and fields that agree.
func consistent(out Profile, o obj, p string) {
	for _, n := range nestedFields {
		only(o[n.name].(obj), n.keys, p+"."+n.name)
	}
	for _, r := range []string{"hour", "day"} {
		only(o["rollups"].(obj)[r].(obj), []string{"enabled", "retention_months"}, p+".rollups."+r)
	}
	if out.PerPersonViews {
		fail(p+".per_person_views", "false: no profile shows one person")
	}
	ids := out.Visitor.Identity
	seen := map[string]bool{}
	for _, id := range ids {
		seen[id] = true
	}
	if len(ids) == 0 || len(seen) != len(ids) {
		fail(p+".visitor.identity", "a non-empty list without repeats")
	}
	if out.K.Min < 1 {
		fail(p+".k.min", "at least 1")
	}
	if out.K.Default < out.K.Min {
		fail(p+".k.default", fmt.Sprintf("at least k.min (%d)", out.K.Min))
	}
	if !out.RawRetention.DayClose && out.RawRetention.Days < 1 {
		fail(p+".raw_retention", "at least 1 day, or day_close")
	}
	if !out.Rollups.Day.Enabled {
		fail(p+".rollups.day.enabled", "true: answers come from daily figures")
	}
	for _, r := range []struct {
		name string
		r    Rollup
	}{{"hour", out.Rollups.Hour}, {"day", out.Rollups.Day}} {
		if r.r.Enabled && r.r.RetentionMonths < 1 {
			fail(p+".rollups."+r.name+".retention_months", "at least 1")
		}
	}
	if out.Rollups.Hour.Enabled && out.TimeResolution != "hour" {
		fail(p+".rollups.hour.enabled", "false when time_resolution is day")
	}
	// Day close would delete raw events an hourly rollup may not have read.
	if out.Rollups.Hour.Enabled && out.RawRetention.DayClose {
		fail(p+".rollups.hour.enabled", "false when raw_retention is day_close")
	}
	if out.Country.Default && !out.Country.Allowed {
		fail(p+".country.default", "false when country.allowed is false")
	}
	if (out.AccessLog.Required || out.AccessLog.Exportable) && !out.AccessLog.Enabled {
		fail(p+".access_log.enabled", "true when the log is required or exportable")
	}
}

var idPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)

// ParseProfiles validates the profiles document: the JSON of
// profiles.json, which the build writes from spec/profiles.yaml. The
// built-in ids are the keys under "profiles", in file order. An optional
// top-level "aliases" object maps an alternative name to one of them.
func ParseProfiles(data []byte) (*Profiles, error) {
	var out *Profiles
	err := protect(func() {
		var doc any
		if err := json.Unmarshal(data, &doc); err != nil {
			fail("document", "valid JSON ("+err.Error()+")")
		}
		top := asObj(doc, "document")
		profiles := asObj(top["profiles"], "profiles")
		ps := &Profiles{ByID: map[string]Profile{}, Aliases: map[string]string{}}
		for _, id := range orderedKeys(data, "profiles") {
			ps.IDs = append(ps.IDs, id)
			ps.ByID[id] = parseProfile(profiles[id], "profiles."+id)
		}
		if len(ps.IDs) == 0 {
			fail("profiles", "a mapping with at least one profile")
		}
		if v, ok := top["aliases"]; ok {
			aliases := asObj(v, "aliases")
			for _, name := range sortedKeys(aliases) {
				path := "aliases." + name
				target := asStr(aliases[name], path)
				if !idPattern.MatchString(name) {
					fail(path, "a name of lowercase letters, digits and -, at most 32")
				}
				if _, builtIn := ps.ByID[name]; builtIn {
					fail(path, "different from the built-in profiles")
				}
				if _, ok := ps.ByID[target]; !ok {
					fail(path, "one of "+strings.Join(ps.IDs, ", "))
				}
				ps.Aliases[name] = target
			}
		}
		out = ps
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// orderedKeys returns the keys of the object under a top-level key, in
// the order the document writes them.
func orderedKeys(data []byte, top string) []string {
	var raw map[string]json.RawMessage
	_ = json.Unmarshal(data, &raw)
	dec := json.NewDecoder(bytes.NewReader(raw[top]))
	var keys []string
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return nil
	}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			break
		}
		keys = append(keys, t.(string))
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			break
		}
	}
	return keys
}

var (
	loadOnce sync.Once
	loaded   *Profiles
	loadErr  error
)

// LoadProfiles reads and validates the profiles.json that ships inside
// the package, generated from spec/profiles.yaml (decision 0010). The
// result is read once and shared; do not change it.
func LoadProfiles() (*Profiles, error) {
	loadOnce.Do(func() {
		b, err := assets.Read("profiles.json")
		if err != nil {
			loadErr = err
			return
		}
		loaded, loadErr = ParseProfiles(b)
	})
	return loaded, loadErr
}

// CustomProfile is a profile the host defines (spec "Custom profiles").
// A field left nil is filled in from the profile named in Extends.
type CustomProfile struct {
	// ID is shown in meta, answers and the compliance documents.
	ID string `json:"id"`
	// For says who the profile is meant for, in the operator's words.
	For string `json:"for"`
	// Extends is a built-in profile (or an alias of one) that fills in
	// every field not given.
	Extends             string                     `json:"extends,omitempty"`
	DeviceStorage       *string                    `json:"device_storage,omitempty"`
	Visitor             *CustomVisitor             `json:"visitor,omitempty"`
	ReferrerHost        *bool                      `json:"referrer_host,omitempty"`
	UTMSource           *bool                      `json:"utm_source,omitempty"`
	Country             *CustomCountry             `json:"country,omitempty"`
	TimeResolution      *string                    `json:"time_resolution,omitempty"`
	RawRetention        *RawRetention              `json:"raw_retention,omitempty"`
	Rollups             *CustomRollups             `json:"rollups,omitempty"`
	K                   *CustomK                   `json:"k,omitempty"`
	PerPersonViews      *bool                      `json:"per_person_views,omitempty"`
	AccessLog           *CustomAccessLog           `json:"access_log,omitempty"`
	EventsWithoutPerson *CustomEventsWithoutPerson `json:"events_without_person,omitempty"`
	Collector           *CustomCollector           `json:"collector,omitempty"`
	Query               *CustomQuery               `json:"query,omitempty"`
}

// The Custom* types hold the parts of a profile a host may set.
type (
	CustomVisitor struct {
		Identity *[]string `json:"identity,omitempty"`
		HashKept *string   `json:"hash_kept,omitempty"`
	}
	CustomCountry struct {
		Allowed *bool `json:"allowed,omitempty"`
		Default *bool `json:"default,omitempty"`
	}
	CustomRollup struct {
		Enabled         *bool `json:"enabled,omitempty"`
		RetentionMonths *int  `json:"retention_months,omitempty"`
	}
	CustomRollups struct {
		Hour *CustomRollup `json:"hour,omitempty"`
		Day  *CustomRollup `json:"day,omitempty"`
	}
	CustomK struct {
		Default *int `json:"default,omitempty"`
		Min     *int `json:"min,omitempty"`
	}
	CustomAccessLog struct {
		Enabled    *bool `json:"enabled,omitempty"`
		Required   *bool `json:"required,omitempty"`
		Exportable *bool `json:"exportable,omitempty"`
	}
	CustomEventsWithoutPerson struct {
		Allowed *bool `json:"allowed,omitempty"`
	}
	CustomCollector struct {
		RoutesRequired *bool `json:"routes_required,omitempty"`
	}
	CustomQuery struct {
		SuppressedRows *string `json:"suppressed_rows,omitempty"`
	}
)

// merge fills over into base key by key; lists and values replace.
func merge(base, over any) any {
	o, ok := over.(map[string]any)
	if !ok {
		return over
	}
	from, _ := base.(map[string]any)
	out := obj{}
	for k, v := range from {
		out[k] = v
	}
	for k, v := range o {
		out[k] = merge(from[k], v)
	}
	return out
}

func toMap(v any) obj {
	b, _ := json.Marshal(v)
	var o obj
	_ = json.Unmarshal(b, &o)
	return o
}

// ResolvedCustom is a custom profile resolved over the one it extends.
type ResolvedCustom struct {
	ID string
	// Extends is the name as the host wrote it, or "".
	Extends string
	Profile Profile
}

// ResolveCustomProfile validates a custom profile under path (the
// setting, "profile") and resolves it over the profile it extends. It
// returns a *ProfileError naming the field.
func ResolveCustomProfile(c CustomProfile, builtIn *Profiles, path string) (*ResolvedCustom, error) {
	var out *ResolvedCustom
	err := protect(func() {
		if !idPattern.MatchString(c.ID) {
			fail(path+".id", "lowercase letters, digits and -, at most 32")
		}
		if _, ok := builtIn.Resolve(c.ID); ok {
			fail(path+".id", "different from the built-in profiles")
		}
		if strings.TrimSpace(c.For) == "" || utf16Len(c.For) > 120 || strings.IndexFunc(c.For, unicode.IsControl) >= 0 {
			fail(path+".for", "one line of text, at most 120 characters")
		}
		fixed := obj{"device_storage": "none", "per_person_views": false}
		base := any(fixed)
		if c.Extends != "" {
			id, ok := builtIn.Resolve(c.Extends)
			if !ok {
				fail(path+".extends", "one of "+strings.Join(builtIn.names(), ", "))
			}
			base = merge(toMap(builtIn.ByID[id]), fixed)
		}
		rest := toMap(c)
		delete(rest, "id")
		delete(rest, "extends")
		out = &ResolvedCustom{ID: c.ID, Extends: c.Extends, Profile: parseProfile(merge(base, rest), path)}
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func utf16Len(s string) int { return len(utf16.Encode([]rune(s))) }
