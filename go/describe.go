package zaehlwerk

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
)

// MonthsOrOff is a number of months a kind of figures is kept, or off.
type MonthsOrOff struct {
	Months int
	Off    bool
}

// MarshalJSON writes the number of months, or false.
func (m MonthsOrOff) MarshalJSON() ([]byte, error) {
	if m.Off {
		return []byte("false"), nil
	}
	return json.Marshal(m.Months)
}

// RawEvents is how long single events are kept: a number of days, or
// until day close.
type RawEvents struct {
	DayClose bool
	Days     int
}

// MarshalJSON writes {"days":n}, or "day_close".
func (r RawEvents) MarshalJSON() ([]byte, error) {
	if r.DayClose {
		return []byte(`"day_close"`), nil
	}
	return json.Marshal(struct {
		Days int `json:"days"`
	}{r.Days})
}

// CollectorRoutes says which routes the browser beacon accepts: a list,
// "host_rule" (a function of the host), "any", or none when the
// collector is off.
type CollectorRoutes struct {
	// Kind is "list", "host_rule", "any" or "" for a collector that is off.
	Kind string
	List []string
}

// MarshalJSON writes the list, the word, or null.
func (c CollectorRoutes) MarshalJSON() ([]byte, error) {
	switch c.Kind {
	case "":
		return []byte("null"), nil
	case "list":
		return json.Marshal(append([]string{}, c.List...))
	}
	return json.Marshal(c.Kind)
}

// Software names the SDK and its version. It is not part of the fingerprint.
type Software struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// Description is what one configuration records, keeps, shows and refuses
// (spec "Compliance description"). Plain data, the same in every SDK. The
// order of the fields is the order of the JSON.
type Description struct {
	Format  int    `json:"format"`
	App     string `json:"app"`
	Profile struct {
		ID  string `json:"id"`
		For string `json:"for"`
		// Custom is set for a profile the host defines.
		Custom           bool   `json:"custom,omitempty"`
		Extends          string `json:"extends,omitempty"`
		WeakeningRefused bool   `json:"weakening_refused"`
	} `json:"profile"`
	PageViews struct {
		Name           string   `json:"name"`
		Server         string   `json:"server"`
		ExcludedRoutes []string `json:"excluded_routes"`
		Bots           string   `json:"bots"`
		Collector      struct {
			Enabled        bool            `json:"enabled"`
			Routes         CollectorRoutes `json:"routes"`
			RoutesRequired bool            `json:"routes_required"`
			Origins        []string        `json:"origins"`
		} `json:"collector"`
	} `json:"page_views"`
	Fields struct {
		Time         string `json:"time"`
		KindAndName  bool   `json:"kind_and_name"`
		Props        string `json:"props"`
		VisitorHash  bool   `json:"visitor_hash"`
		ReferrerHost bool   `json:"referrer_host"`
		UTMSource    bool   `json:"utm_source"`
		Country      bool   `json:"country"`
		DeviceClass  bool   `json:"device_class"`
	} `json:"fields"`
	Visitor struct {
		Identity           []string `json:"identity"`
		Hash               string   `json:"hash"`
		HashKept           string   `json:"hash_kept"`
		SaltKept           string   `json:"salt_kept"`
		LinkableAcrossDays bool     `json:"linkable_across_days"`
		DeviceStorage      string   `json:"device_storage"`
	} `json:"visitor"`
	Events struct {
		Declared      []string            `json:"declared"`
		Props         map[string][]string `json:"props"`
		OtherNames    string              `json:"other_names"`
		OtherProps    string              `json:"other_props"`
		WithoutPerson []string            `json:"without_person,omitempty"`
	} `json:"events"`
	Retention struct {
		RawEvents        RawEvents   `json:"raw_events"`
		RollupHourMonths MonthsOrOff `json:"rollup_hour_months"`
		RollupDayMonths  MonthsOrOff `json:"rollup_day_months"`
		AccessLog        string      `json:"access_log"`
		Jobs             string      `json:"jobs"`
	} `json:"retention"`
	Answers struct {
		TimeResolution string `json:"time_resolution"`
		K              struct {
			Value   int `json:"value"`
			Default int `json:"default"`
			Min     int `json:"min"`
		} `json:"k"`
		RowsBelowK         string `json:"rows_below_k"`
		PerPersonViews     bool   `json:"per_person_views"`
		MaxPeriodDays      int    `json:"max_period_days"`
		VisitorsAcrossDays string `json:"visitors_across_days"`
	} `json:"answers"`
	Access struct {
		Authorize string `json:"authorize"`
		Actor     string `json:"actor"`
		AccessLog struct {
			Enabled    bool `json:"enabled"`
			Required   bool `json:"required"`
			Exportable bool `json:"exportable"`
		} `json:"access_log"`
		AccessLogEntry []string `json:"access_log_entry"`
	} `json:"access"`
	NeverRecorded []string `json:"never_recorded"`
	// Clock is "host" when the host sets Now: times come from its clock.
	Clock string `json:"clock,omitempty"`
	// Software and Fingerprint are left out of the fingerprint's input.
	Software    *Software `json:"software,omitempty"`
	Fingerprint string    `json:"fingerprint,omitempty"`
}

// JSON returns the description as JSON.stringify would write it without
// indentation: the same bytes in every SDK.
func (d Description) JSON() (string, error) { return jsJSON(d, false) }

// CanonicalJSON returns the value as JSON with keys sorted at every level
// and no white space.
func CanonicalJSON(v any) (string, error) { return jsJSON(v, true) }

// sortedUnique sorts as JavaScript's default sort does, without repeats.
func sortedUnique(list []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, s := range list {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return lessUTF16(out[i], out[j]) })
	return out
}

// DescribeConfiguration describes what this configuration records, keeps,
// shows and refuses. It validates like the TypeScript SDK and returns a
// *ConfigError for a configuration it would refuse. It opens nothing and
// calls no function of the host.
func DescribeConfiguration(c Config) (*Description, error) {
	r, err := resolveConfig(c)
	if err != nil {
		return nil, err
	}
	p := r.profile
	country := p.Country.Allowed && r.country
	referrer := p.ReferrerHost

	d := &Description{Format: 1, App: r.app}
	d.Profile.ID = r.profileName
	d.Profile.For = p.For
	d.Profile.Custom = r.custom
	d.Profile.Extends = r.extends
	d.Profile.WeakeningRefused = true

	d.PageViews.Name = "route_template"
	d.PageViews.Server = r.views
	d.PageViews.ExcludedRoutes = sortedUnique(r.exclude)
	d.PageViews.Bots = "excluded"
	col := &d.PageViews.Collector
	col.Enabled = r.collector != nil
	col.RoutesRequired = p.Collector.RoutesRequired
	col.Origins = []string{}
	if r.collector != nil {
		col.Origins = sortedUnique(r.collector.Origins)
		switch {
		case r.collector.RoutesFunc != nil:
			col.Routes = CollectorRoutes{Kind: "host_rule"}
		case r.collector.Routes != nil:
			col.Routes = CollectorRoutes{Kind: "list", List: sortedUnique(r.collector.Routes)}
		default:
			col.Routes = CollectorRoutes{Kind: "any"}
		}
	}

	d.Fields.Time = p.TimeResolution
	d.Fields.KindAndName = true
	d.Fields.Props = "allow_listed"
	d.Fields.VisitorHash = true
	d.Fields.ReferrerHost = referrer
	// No SDK records utm_source yet, whatever the profile allows; when
	// one does, this and never_recorded follow the profile.
	d.Fields.UTMSource = false
	d.Fields.Country = country
	d.Fields.DeviceClass = true

	d.Visitor.Identity = []string{}
	for _, s := range p.Visitor.Identity {
		if s != "user_id" || r.identify {
			d.Visitor.Identity = append(d.Visitor.Identity, s)
		}
	}
	d.Visitor.Hash = "sha256_daily_salt"
	d.Visitor.HashKept = p.Visitor.HashKept
	d.Visitor.SaltKept = "until_day_close"
	d.Visitor.DeviceStorage = p.DeviceStorage

	declared := append([]string{}, r.events...)
	d.Events.Props = map[string][]string{}
	for name, keys := range r.props {
		declared = append(declared, name)
		d.Events.Props[name] = sortedUnique(keys)
	}
	d.Events.Declared = sortedUnique(declared)
	d.Events.OtherNames = "recorded_without_props"
	d.Events.OtherProps = "dropped"
	if len(r.noPerson) > 0 {
		d.Events.WithoutPerson = r.noPerson
	}

	if p.RawRetention.DayClose {
		d.Retention.RawEvents = RawEvents{DayClose: true}
	} else {
		days := p.RawRetention.Days
		if r.retention.RawDays != nil {
			days = *r.retention.RawDays
		}
		d.Retention.RawEvents = RawEvents{Days: days}
	}
	d.Retention.RollupHourMonths = rollupMonths(p.Rollups.Hour, r.retention.RollupHourMonths)
	d.Retention.RollupDayMonths = rollupMonths(p.Rollups.Day, r.retention.RollupDayMonths)
	d.Retention.AccessLog = "host"
	d.Retention.Jobs = r.jobs

	d.Answers.TimeResolution = p.TimeResolution
	d.Answers.K.Value, d.Answers.K.Default, d.Answers.K.Min = r.k, p.K.Default, p.K.Min
	d.Answers.RowsBelowK = "shown_without_numbers"
	if p.Query.SuppressedRows == "hide" {
		d.Answers.RowsBelowK = "left_out"
	}
	d.Answers.PerPersonViews = p.PerPersonViews
	d.Answers.MaxPeriodDays = r.maxPeriod
	d.Answers.VisitorsAcrossDays = "visitor_days"

	d.Access.Authorize = "host_callback"
	d.Access.Actor = "host_id_or_anonymous"
	d.Access.AccessLog.Enabled = r.accessLog
	d.Access.AccessLog.Required = p.AccessLog.Required
	d.Access.AccessLog.Exportable = r.accessLog && p.AccessLog.Exportable
	d.Access.AccessLogEntry = []string{"at", "app", "actor", "action", "question", "outcome"}

	d.NeverRecorded = []string{
		"full_urls", "query_strings", "ip_addresses", "user_agents",
		"visitor_user_ids", "cookies_or_device_storage",
	}
	if !referrer {
		d.NeverRecorded = append(d.NeverRecorded, "referrer_host")
	}
	d.NeverRecorded = append(d.NeverRecorded, "utm_source")
	if !country {
		d.NeverRecorded = append(d.NeverRecorded, "country")
	}
	if r.hostClock {
		d.Clock = "host"
	}

	body, err := CanonicalJSON(d)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256([]byte(body))
	d.Software = &Software{Name: "zaehlwerk", Version: Version}
	d.Fingerprint = "sha256:" + hex.EncodeToString(sum[:])
	return d, nil
}

func rollupMonths(r Rollup, override *int) MonthsOrOff {
	if !r.Enabled {
		return MonthsOrOff{Off: true}
	}
	if override != nil {
		return MonthsOrOff{Months: *override}
	}
	return MonthsOrOff{Months: r.RetentionMonths}
}
