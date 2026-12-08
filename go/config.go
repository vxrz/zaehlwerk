package zaehlwerk

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
)

// CollectMaxBodyLimit is the largest body limit a collector may set, in bytes.
const CollectMaxBodyLimit = 65536

// RecordInput is a finished server request, as an adapter passes it to
// Record and to a views rule.
type RecordInput struct {
	Method string
	// Route is the matched route template with :name parameters, or "".
	Route string
	// Status is the response status; there is no default, so a zero
	// status is not a page view.
	Status int
	// ContentType is the response's Content-Type.
	ContentType string
	// Headers are the request headers: User-Agent, Referer, X-Forwarded-For
	// and the prefetch headers are read.
	Headers http.Header
	// RemoteAddress is the connection's address, as http.Request.RemoteAddr
	// has it ("203.0.113.7:51234" is fine).
	RemoteAddress string
	// Request is the host's own request object, passed to Config.Identify.
	Request any
	// At is when the request happened, in integer ms UTC; 0 means now.
	At int64
}

// Warning is something the host should know about, passed to
// Config.OnWarning.
type Warning struct {
	// Code is "forwarded_for_ignored", "day_close_overdue", "job_failed"
	// or "record_failed" (the collector could not record a beacon).
	Code    string
	Message string
	// LastDayClose is set with "day_close_overdue": the last closed day,
	// or nil if none.
	LastDayClose *string
	// Err is set with "job_failed" and "record_failed": what failed.
	Err error
}

// Retention shortens how long data is kept. A nil field keeps the
// profile's value; a profile's value can only be shortened.
type Retention struct {
	RollupHourMonths *int
	RollupDayMonths  *int
	RawDays          *int
}

// TrustProxy says which proxies the SDK trusts for the client address:
// a hop count (1 to 16) or a list of proxy addresses. Not trusting any
// proxy is a nil *TrustProxy.
type TrustProxy struct {
	Hops      int
	Addresses []string
}

// Action is what Config.Authorize is asked about.
type Action string

const (
	// ActionView reads statistics (meta and stats).
	ActionView Action = "view"
	// ActionAdmin administers; it may also read the access log.
	ActionAdmin Action = "admin"
	// ActionAudit reads the access log.
	ActionAudit Action = "audit"
)

// CollectorConfig turns the browser beacon on. A Collector that is nil
// is off; an empty one is on for any route template.
type CollectorConfig struct {
	// Routes is the known route templates. A non-nil empty list accepts
	// no route. RoutesFunc is the alternative: a rule the host provides.
	Routes     []string
	RoutesFunc func(route string) bool
	// Origins are allowed besides the same origin (CORS).
	Origins []string
	// BodyLimit is the largest body in bytes; 0 means 1024.
	BodyLimit int
	// RateLimit is requests per client address and minute; 0 means 60.
	RateLimit int
	// RateLimitKey is a host-provided key (a session or tenant, never
	// the user id) for the rate limit. It gets the *http.Request; "",
	// a key over 256 characters and a panic count as no key.
	RateLimitKey func(request any) string
	// RateLimitPerAddress applies when RateLimitKey is used; 0 means
	// ten times RateLimit.
	RateLimitPerAddress int
}

// Dashboard sets how the dashboard looks.
type Dashboard struct {
	Title string
	// Locale is "de" or "en".
	Locale string
	// Theme maps --zw-* custom properties to CSS values.
	Theme map[string]string
}

// Config is what a host passes to configure Zählwerk: the settings that
// validation and the compliance description need, and what ingestion, the
// jobs, the query layer and the HTTP handler need. Zero values mean "not
// set" and take the spec's default.
type Config struct {
	// Database is the host's connection pool, with its Dialect (SQLite or
	// Postgres). New needs both; Validate and DescribeConfiguration do not.
	Database *sql.DB
	Dialect  Dialect
	// OnWarning receives warnings; the default writes to the standard log.
	OnWarning func(Warning)

	// Profile is a built-in profile id or an alias. Give either Profile
	// or CustomProfile.
	Profile       string
	CustomProfile *CustomProfile

	App           string
	TablePrefix   string
	BasePath      string
	MaxPeriodDays int
	K             int
	Retention     Retention

	Props               map[string][]string
	Events              []string
	EventsWithoutPerson []string
	// ModulesDepth is 1 to 8; nil means 1.
	ModulesDepth  *int
	RoutesExclude []string

	// Views is "html" (default), "all" or "none"; ViewsFunc is the
	// alternative, a rule the host provides.
	Views     string
	ViewsFunc func(RecordInput) bool
	// Bots is "exclude" (default). "separate" is not available yet.
	Bots string

	// Identify returns the user id behind a request. The HTTP handler
	// passes its *http.Request; a host that calls Record or Track passes
	// what it likes in RecordInput.Request or Request.Request.
	Identify func(request any) string
	// Authorize says whether a request may do an action on the HTTP API
	// (meta and stats need ActionView; the access log needs ActionAudit
	// or ActionAdmin). With nil, every request is denied. A panic is
	// answered 500 without detail. The dashboard page and the collector
	// never ask it.
	Authorize func(r *http.Request, action Action) bool
	// Country looks up a country code from an IP address.
	Country    func(ip string) string
	TrustProxy *TrustProxy
	Collector  *CollectorConfig

	// Jobs is "auto" (default) or "manual"; JobsDriver is the alternative,
	// a job system the host provides.
	Jobs       string
	JobsDriver JobsDriver
	// AccessLog is nil for the profile's default.
	AccessLog *bool
	// OnAccess receives every question Ask is given, refused ones too,
	// before it is answered, whether or not the access log is on; an
	// error stops the question and Ask returns it, and a panic is not
	// recovered. Ask calls it from the caller's goroutine, so it must be
	// safe for concurrent use. The HTTP handler also calls it for each
	// read of the access log (AccessEntry.Action "access_log"), refused
	// ones too, from the request's goroutine.
	OnAccess func(ctx context.Context, e AccessEntry) error
	// Now is the host's clock in integer ms UTC, for demo and test
	// instances.
	Now       func() int64
	Dashboard *Dashboard
}

// ConfigError is a refused configuration: Setting names the offending
// setting by the same path the TypeScript SDK uses, for example
// "collector.routes" or "retention.rawDays".
type ConfigError struct {
	Setting string
	Detail  string
}

func (e *ConfigError) Error() string {
	return "zaehlwerk: invalid configuration: " + e.Setting + ": " + e.Detail
}

func bad(setting, detail string) *ConfigError {
	return &ConfigError{Setting: setting, Detail: detail}
}

// resolved is the configuration with every default applied.
type resolved struct {
	profileName string // as the host wrote it
	profile     Profile
	custom      bool
	extends     string // as the host wrote it
	app         string
	tablePrefix string
	basePath    string // "/" or a path without a trailing slash
	maxPeriod   int
	k           int
	retention   Retention
	props       map[string][]string
	events      []string
	noPerson    []string
	exclude     []string
	views       string // "html", "all", "none" or "host_rule"
	identify    bool
	country     bool
	collector   *CollectorConfig
	jobs        string // "auto", "manual" or "host_driver"
	accessLog   bool
	hostClock   bool
}

var (
	tablePrefixPattern = regexp.MustCompile(`^[a-z0-9_]{1,16}$`)
	basePathPattern    = regexp.MustCompile(`^/[A-Za-z0-9._~\-/]*$`)
	themeKeyPattern    = regexp.MustCompile(`^--zw-[a-z0-9-]+$`)
)

func themeValueOK(v string) bool {
	if n := utf16Len(v); n < 1 || n > 200 || strings.Contains(v, "/*") {
		return false
	}
	return strings.IndexFunc(v, func(r rune) bool {
		return r < 0x20 || strings.ContainsRune(`;{}<>\"'`, r)
	}) < 0
}

func nonEmptyList(v []string, setting string) error {
	for _, s := range v {
		if s == "" {
			return bad(setting, "must be a list of non-empty strings")
		}
	}
	return nil
}

func months(v *int, max int, setting string) error {
	if v == nil {
		return nil
	}
	if *v < 0 {
		return bad(setting, "must be a non-negative integer")
	}
	if *v > max {
		return bad(setting, fmt.Sprintf("is %d but the profile allows at most %d; it can only be shortened", *v, max))
	}
	return nil
}

func oneOfNames(v, setting string, allowed ...string) error {
	for _, a := range append(allowed, "") {
		if v == a {
			return nil
		}
	}
	quoted := make([]string, len(allowed))
	for i, a := range allowed {
		quoted[i] = "'" + a + "'"
	}
	return bad(setting, "must be one of "+strings.Join(quoted, ", "))
}

func resolveProfile(c Config) (*resolved, error) {
	ps, err := LoadProfiles()
	if err != nil {
		return nil, err
	}
	r := &resolved{}
	if c.CustomProfile != nil {
		if c.Profile != "" {
			return nil, bad("profile", "give either a profile id or a custom profile, not both")
		}
		cp, err := ResolveCustomProfile(*c.CustomProfile, ps, "profile")
		if err != nil {
			if pe, ok := err.(*ProfileError); ok {
				return nil, bad(pe.Path, "must be "+pe.Expected)
			}
			return nil, err
		}
		r.profileName, r.profile, r.custom, r.extends = cp.ID, cp.Profile, true, cp.Extends
		return r, nil
	}
	id, ok := ps.Resolve(c.Profile)
	if !ok {
		return nil, bad("profile", "must be one of "+strings.Join(ps.IDs, ", ")+", or a custom profile")
	}
	r.profileName, r.profile = c.Profile, ps.ByID[id]
	return r, nil
}

// JobsDriver is a job system the host runs deletion and day close in
// (for example a workflow engine). Setting one makes the description
// say "host_driver" and the instance starts no scheduler. Handing a round
// of the jobs over to the driver is not implemented yet: RunJobs and the
// overdue check run them in-process.
type JobsDriver interface {
	// Name says which job system it is, for messages.
	Name() string
}

// Validate checks the configuration like the TypeScript SDK does at
// start-up and returns a *ConfigError naming the first setting it
// refuses, in the order TypeScript checks them. A bad custom profile is
// a *ConfigError too, with the profile field as its Setting (for example
// "profile.k.min"). Only LoadProfiles and ParseProfiles return a
// *ProfileError.
func (c Config) Validate() error {
	_, err := resolveConfig(c)
	return err
}

func resolveConfig(c Config) (*resolved, error) {
	r, err := resolveProfile(c)
	if err != nil {
		return nil, err
	}
	p, id := r.profile, r.profileName

	r.app = c.App
	if r.app == "" {
		r.app = "default"
	}
	if utf16Len(r.app) > 64 {
		return nil, bad("app", "must be a string of 1 to 64 characters")
	}
	r.tablePrefix = c.TablePrefix
	if r.tablePrefix == "" {
		r.tablePrefix = "zw_"
	}
	if !tablePrefixPattern.MatchString(r.tablePrefix) {
		return nil, bad("tablePrefix", "must match [a-z0-9_]{1,16}")
	}
	r.k = c.K
	if r.k == 0 {
		r.k = p.K.Default
	}
	if r.k < p.K.Min {
		return nil, bad("k", fmt.Sprintf("must be an integer of at least %d under %s", p.K.Min, id))
	}
	r.maxPeriod = c.MaxPeriodDays
	if r.maxPeriod == 0 {
		r.maxPeriod = 366
	}
	if r.maxPeriod < 1 {
		return nil, bad("maxPeriodDays", "must be a positive integer")
	}

	r.props = map[string][]string{}
	for _, name := range sortedKeysOf(c.Props) {
		keys := c.Props[name]
		if name == "" {
			return nil, bad("props", "an event name is empty")
		}
		if err := nonEmptyList(keys, "props."+name); err != nil {
			return nil, err
		}
		r.props[name] = append([]string{}, keys...)
	}
	if err := nonEmptyList(c.Events, "events"); err != nil {
		return nil, err
	}
	if err := nonEmptyList(c.EventsWithoutPerson, "eventsWithoutPerson"); err != nil {
		return nil, err
	}
	if len(c.EventsWithoutPerson) > 0 && !p.EventsWithoutPerson.Allowed {
		return nil, bad("eventsWithoutPerson", id+" does not allow events without a person")
	}
	for _, n := range c.EventsWithoutPerson {
		if strings.HasPrefix(n, "/") {
			return nil, bad("eventsWithoutPerson", "a name starting with / is a route, and a view always has a person")
		}
	}
	r.noPerson = sortedUnique(c.EventsWithoutPerson)
	r.events = sortedUnique(append(append([]string{}, c.Events...), c.EventsWithoutPerson...))

	if d := c.ModulesDepth; d != nil && (*d < 1 || *d > 8) {
		return nil, bad("modules.depth", "must be an integer from 1 to 8")
	}
	if err := nonEmptyList(c.RoutesExclude, "routes.exclude"); err != nil {
		return nil, bad("routes.exclude", "must be a list of templates or prefixes ending in *")
	}
	r.exclude = c.RoutesExclude

	r.views = c.Views
	switch {
	case c.ViewsFunc != nil && c.Views != "":
		return nil, bad("views", "give either a name or a function, not both")
	case c.ViewsFunc != nil:
		r.views = "host_rule"
	default:
		if err := oneOfNames(c.Views, "views", "html", "all", "none"); err != nil {
			return nil, err
		}
		if r.views == "" {
			r.views = "html"
		}
	}
	if err := oneOfNames(c.Bots, "bots", "exclude", "separate"); err != nil {
		return nil, err
	}
	if c.Bots == "separate" {
		return nil, bad("bots", "'separate' is not available yet")
	}

	if c.Identify != nil {
		hasUserID := false
		for _, s := range p.Visitor.Identity {
			hasUserID = hasUserID || s == "user_id"
		}
		if !hasUserID {
			return nil, bad("identify", id+" uses no user ids")
		}
		r.identify = true
	}
	if c.Country != nil {
		if !p.Country.Allowed {
			return nil, bad("country", id+" keeps no country")
		}
		r.country = true
	}

	switch {
	case c.JobsDriver != nil && c.Jobs != "":
		return nil, bad("jobs", "give either 'auto', 'manual' or a jobs driver, not several")
	case c.JobsDriver != nil:
		r.jobs = "host_driver"
	default:
		if err := oneOfNames(c.Jobs, "jobs", "auto", "manual"); err != nil {
			return nil, err
		}
		r.jobs = c.Jobs
		if r.jobs == "" {
			r.jobs = "auto"
		}
	}

	r.accessLog = p.AccessLog.Enabled
	if c.AccessLog != nil {
		r.accessLog = *c.AccessLog
	}
	if !r.accessLog && p.AccessLog.Required {
		return nil, bad("accessLog", id+" requires the access log")
	}
	r.hostClock = c.Now != nil

	if err := checkDashboard(c.Dashboard); err != nil {
		return nil, err
	}
	if err := checkBasePath(c.BasePath); err != nil {
		return nil, err
	}
	r.basePath = normalBasePath(c.BasePath)
	if err := checkRetention(c.Retention, p); err != nil {
		return nil, err
	}
	r.retention = c.Retention
	if err := checkTrustProxy(c.TrustProxy); err != nil {
		return nil, err
	}
	if err := checkCollector(c.Collector, p); err != nil {
		return nil, err
	}
	r.collector = c.Collector
	return r, nil
}

// sortedKeysOf returns the keys of a map in order, so the first error is
// the same on every run.
func sortedKeysOf[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func checkDashboard(d *Dashboard) error {
	if d == nil {
		return nil
	}
	if err := oneOfNames(d.Locale, "dashboard.locale", "de", "en"); err != nil {
		return err
	}
	if d.Title != "" && (strings.TrimSpace(d.Title) == "" || utf16Len(d.Title) > 200) {
		return bad("dashboard.title", "must be a non-empty string of at most 200 characters")
	}
	for _, key := range sortedKeysOf(d.Theme) {
		value := d.Theme[key]
		if !themeKeyPattern.MatchString(key) {
			return bad("dashboard.theme."+key, "is not a --zw- custom property name")
		}
		if !themeValueOK(value) {
			return bad("dashboard.theme."+key, `must be a CSS value of at most 200 characters without ; { } < > \ /* quotes or control characters`)
		}
	}
	return nil
}

func checkRetention(v Retention, p Profile) error {
	if err := months(v.RollupHourMonths, p.Rollups.Hour.RetentionMonths, "retention.rollupHourMonths"); err != nil {
		return err
	}
	if err := months(v.RollupDayMonths, p.Rollups.Day.RetentionMonths, "retention.rollupDayMonths"); err != nil {
		return err
	}
	if v.RawDays != nil {
		if p.RawRetention.DayClose {
			return bad("retention.rawDays", "the profile keeps raw events only until day close")
		}
		return months(v.RawDays, p.RawRetention.Days, "retention.rawDays")
	}
	return nil
}

func checkBasePath(v string) error {
	if v != "" && (!basePathPattern.MatchString(v) || strings.Contains(v, "//")) {
		return bad("basePath", "must be a path such as /zw (letters, digits, . _ ~ - and /)")
	}
	return nil
}

// normalBasePath is the default /zw, the path without trailing slashes, or
// "/".
func normalBasePath(v string) string {
	if v == "" {
		return "/zw"
	}
	if t := strings.TrimRight(v, "/"); t != "" {
		return t
	}
	return "/"
}

func checkTrustProxy(t *TrustProxy) error {
	if t == nil {
		return nil
	}
	if t.Hops != 0 && t.Addresses == nil {
		if t.Hops < 1 || t.Hops > 16 {
			return bad("trustProxy", "a hop count must be 1 to 16")
		}
		return nil
	}
	if t.Hops == 0 && t.Addresses != nil {
		return nonEmptyList(t.Addresses, "trustProxy")
	}
	return bad("trustProxy", "must be false, a hop count or a list of proxy addresses")
}

func checkCollector(c *CollectorConfig, p Profile) error {
	if c == nil {
		return nil
	}
	if c.Routes != nil && c.RoutesFunc != nil {
		return bad("collector.routes", "give either a list or a function, not both")
	}
	if c.Routes != nil {
		if err := nonEmptyList(c.Routes, "collector.routes"); err != nil {
			return err
		}
	}
	if p.Collector.RoutesRequired && c.Routes == nil && c.RoutesFunc == nil {
		return bad("collector", "this profile accepts the collector only with collector.routes, the allow-list of routes")
	}
	if err := nonEmptyList(c.Origins, "collector.origins"); err != nil {
		return err
	}
	for _, n := range []struct {
		key string
		v   int
	}{{"bodyLimit", c.BodyLimit}, {"rateLimit", c.RateLimit}, {"rateLimitPerAddress", c.RateLimitPerAddress}} {
		if n.v < 0 {
			return bad("collector."+n.key, "must be a positive integer")
		}
	}
	if c.BodyLimit > CollectMaxBodyLimit {
		return bad("collector.bodyLimit", fmt.Sprintf("must be at most %d", CollectMaxBodyLimit))
	}
	return nil
}
