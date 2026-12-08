package zaehlwerk

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	hourMS = 3_600_000
	dayMS  = 86_400_000
	// maxPropString is the longest prop string value, in UTF-16 code units.
	maxPropString = 64
)

// SaltSource gives the 32 random bytes of one UTC day.
type SaltSource interface {
	// SaltFor returns the salt of a UTC day (YYYY-MM-DD), or nil when the
	// day is closed: its salt is gone for good.
	SaltFor(ctx context.Context, day string) ([]byte, error)
}

// MemorySalts is a process-local SaltSource: a random salt per UTC day,
// kept in memory. It is for tests; a Zaehlwerk keeps its salts in the
// database, so every process shares them.
type MemorySalts struct {
	mu    sync.Mutex
	salts map[string][]byte
}

// SaltFor implements SaltSource.
func (m *MemorySalts) SaltFor(_ context.Context, day string) ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.salts == nil {
		m.salts = map[string][]byte{}
	}
	s, ok := m.salts[day]
	if !ok {
		s = make([]byte, 32)
		if _, err := rand.Read(s); err != nil {
			return nil, err
		}
		m.salts[day] = s
	}
	return append([]byte{}, s...), nil
}

// DayClosedError says the event's day is closed: its salt is gone, so the
// event is not recorded.
type DayClosedError struct{ Day string }

func (e *DayClosedError) Error() string { return "zaehlwerk: day " + e.Day + " is closed" }

// Identity is what the visitor hash may read.
type Identity struct {
	UserID    string
	IP        string
	UserAgent string
}

// VisitorHash is the daily visitor hash, byte layout per spec "Visitor
// hash": sha256(salt ‖ app ‖ 0x00 ‖ identity)[0..16] as 32 lowercase hex
// characters, the identity being `u:<user id>` or `a:<ip>` ‖ 0x00 ‖
// `<user agent>`, whichever allowed source comes first in order. It
// returns nil when no allowed source has a value, and a *DayClosedError
// when the day is closed.
func VisitorHash(ctx context.Context, order []string, id Identity, app string, at int64, salts SaltSource) (*string, error) {
	var ident []byte
	for _, source := range order {
		if source == "user_id" && id.UserID != "" {
			ident = []byte("u:" + id.UserID)
			break
		}
		if source == "ip_ua" && id.IP != "" {
			ident = []byte("a:" + id.IP + "\x00" + id.UserAgent)
			break
		}
	}
	if ident == nil {
		return nil, nil
	}
	day := UTCDay(at)
	salt, err := salts.SaltFor(ctx, day)
	if err != nil {
		return nil, err
	}
	if salt == nil {
		return nil, &DayClosedError{Day: day}
	}
	if len(salt) != 32 {
		return nil, errors.New("zaehlwerk: salt must be exactly 32 bytes")
	}
	h := sha256.New()
	h.Write(salt)
	h.Write([]byte(app))
	h.Write([]byte{0})
	h.Write(ident)
	s := hex.EncodeToString(h.Sum(nil)[:16])
	return &s, nil
}

func floorDiv(a, b int64) int64 {
	q := a / b
	if a%b != 0 && (a < 0) != (b < 0) {
		q--
	}
	return q
}

// TruncateTS floors a millisecond timestamp to the start of its UTC hour
// ("hour") or day (anything else).
func TruncateTS(at int64, resolution string) int64 {
	unit := int64(dayMS)
	if resolution == "hour" {
		unit = hourMS
	}
	return floorDiv(at, unit) * unit
}

// UTCDay is the UTC day (YYYY-MM-DD) of a millisecond timestamp.
func UTCDay(at int64) string {
	return time.UnixMilli(at).UTC().Format("2006-01-02")
}

var (
	tabletUA = regexp.MustCompile(`(?i)iPad|Tablet|Kindle|Silk`)
	phoneUA  = regexp.MustCompile(`(?i)Windows Phone`)
	androidA = regexp.MustCompile(`(?i)Android`)
	mobileUA = regexp.MustCompile(`(?i)Mobile`)
	mobiUA   = regexp.MustCompile(`(?i)Mobi|iPhone|iPod|Windows Phone`)
)

// ClassifyDevice is the coarse device class of a user agent: "desktop",
// "mobile" or "tablet". No browser versions are kept.
func ClassifyDevice(userAgent string) string {
	switch {
	case tabletUA.MatchString(userAgent):
		return "tablet"
	case phoneUA.MatchString(userAgent):
		return "mobile"
	case androidA.MatchString(userAgent):
		if mobileUA.MatchString(userAgent) {
			return "mobile"
		}
		return "tablet"
	case mobiUA.MatchString(userAgent):
		return "mobile"
	}
	return "desktop"
}

// FilterProps keeps only allow-listed keys, in the allow-list's order,
// with string values of at most 64 characters (UTF-16 code units, as in
// TypeScript), finite numbers or booleans. Numbers may be any Go integer
// or float type. It returns the JSON text that is stored, or "" when
// nothing is left.
func FilterProps(props map[string]any, allowed []string) string {
	if props == nil || allowed == nil {
		return ""
	}
	var b strings.Builder
	seen := map[string]bool{}
	n := 0
	for _, key := range allowed {
		// TypeScript assigns into a plain object, where assigning to
		// __proto__ changes nothing: the key is never stored.
		v, ok := props[key]
		if !ok || seen[key] || key == "__proto__" {
			continue
		}
		text, ok := propJSON(v)
		if !ok {
			continue
		}
		seen[key] = true
		if n == 0 {
			b.WriteByte('{')
		} else {
			b.WriteByte(',')
		}
		b.WriteString(jsString(key) + ":" + text)
		n++
	}
	if n == 0 {
		return ""
	}
	b.WriteByte('}')
	return b.String()
}

// propJSON writes one allowed prop value as JSON.stringify does.
func propJSON(v any) (string, bool) {
	switch v := v.(type) {
	case string:
		if utf16Len(v) > maxPropString {
			return "", false
		}
		return jsString(v), true
	case bool:
		return strconv.FormatBool(v), true
	case int:
		return jsNumber(float64(v)), true
	case int8:
		return jsNumber(float64(v)), true
	case int16:
		return jsNumber(float64(v)), true
	case int32:
		return jsNumber(float64(v)), true
	case int64:
		return jsNumber(float64(v)), true
	case uint:
		return jsNumber(float64(v)), true
	case uint8:
		return jsNumber(float64(v)), true
	case uint16:
		return jsNumber(float64(v)), true
	case uint32:
		return jsNumber(float64(v)), true
	case uint64:
		return jsNumber(float64(v)), true
	case float32:
		return jsNumber(float64(v)), !math.IsNaN(float64(v)) && !math.IsInf(float64(v), 0)
	case float64:
		return jsNumber(v), !math.IsNaN(v) && !math.IsInf(v, 0)
	}
	return "", false
}

// jsNumber formats a finite number as JavaScript's Number toString does.
func jsNumber(f float64) string {
	if f == 0 {
		return "0" // also -0
	}
	neg := f < 0
	if neg {
		f = -f
	}
	// Shortest digits that round-trip, as d.ddde±x.
	e := strconv.FormatFloat(f, 'e', -1, 64)
	mant, expText, _ := strings.Cut(e, "e")
	exp, _ := strconv.Atoi(expText)
	digits := strings.Replace(mant, ".", "", 1)
	k, n := len(digits), exp+1 // value = 0.digits × 10^n
	var out string
	switch {
	case k <= n && n <= 21:
		out = digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		out = digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		out = "0." + strings.Repeat("0", -n) + digits
	default:
		sign := "+"
		if n-1 < 0 {
			sign = "-"
		}
		abs := n - 1
		if abs < 0 {
			abs = -abs
		}
		if k == 1 {
			out = digits + "e" + sign + strconv.Itoa(abs)
		} else {
			out = digits[:1] + "." + digits[1:] + "e" + sign + strconv.Itoa(abs)
		}
	}
	if neg {
		return "-" + out
	}
	return out
}

// EventRow is one row of the events table: what ingestion keeps of a
// request or a track call. A nil pointer is NULL, "not recorded".
type EventRow struct {
	// TS is the start of the UTC hour or day, in integer ms.
	TS   int64
	App  string
	Kind string // "view" or "event"
	Name string
	// Props is JSON text, or "" for NULL.
	Props        string
	Visitor      *string
	ReferrerHost *string
	Country      *string
	Device       string
}

// IngestInput is a view (Kind "view") or a track call (Kind "event").
type IngestInput struct {
	Kind string
	// Route is the route template of a view; "" means no route matched.
	Route string
	// Name is the event name of a track call.
	Name  string
	Props map[string]any
	// Referrer is the full referrer URL of a view.
	Referrer  string
	IP        string
	UserAgent string
	UserID    string
	// At is the time in integer ms UTC.
	At int64
}

// IngestContext is what ingestion needs besides the input.
type IngestContext struct {
	Profile Profile
	App     string
	// Props is the allow-list of prop keys per event name.
	Props map[string][]string
	Salts SaltSource
	// Country looks up a country code from an IP address; nil is off.
	Country func(ip string) string
}

// Ingest is the only place the IP address, user agent, user id and raw
// path are read. The row it returns carries none of them. A nil row
// means "not recorded". A *DayClosedError means the event's day is
// closed.
func Ingest(ctx context.Context, in IngestInput, ic IngestContext) (*EventRow, error) {
	profile := ic.Profile
	var name, propsJSON string
	switch in.Kind {
	case "view":
		if in.Route == "" {
			return nil, nil
		}
		name = in.Route
	case "event":
		if in.Name == "" {
			return nil, errors.New("zaehlwerk: ingest: event name must be a non-empty string")
		}
		name = in.Name
		propsJSON = FilterProps(in.Props, ic.Props[name])
	default:
		return nil, fmt.Errorf("zaehlwerk: ingest: unknown kind %q", in.Kind)
	}

	visitor, err := VisitorHash(ctx, profile.Visitor.Identity,
		Identity{UserID: in.UserID, IP: in.IP, UserAgent: in.UserAgent}, ic.App, in.At, ic.Salts)
	if err != nil {
		return nil, err
	}

	var country *string
	if profile.Country.Allowed && ic.Country != nil && in.IP != "" {
		country = normalizeCountry(ic.Country(in.IP))
	}
	var referrer *string
	if profile.ReferrerHost && in.Kind == "view" {
		referrer = ReferrerHost(in.Referrer)
	}
	return &EventRow{
		TS:           TruncateTS(in.At, profile.TimeResolution),
		App:          ic.App,
		Kind:         in.Kind,
		Name:         name,
		Props:        propsJSON,
		Visitor:      visitor,
		ReferrerHost: referrer,
		Country:      country,
		Device:       ClassifyDevice(in.UserAgent),
	}, nil
}

var countryCode = regexp.MustCompile(`^[A-Z]{2}$`)

func normalizeCountry(code string) *string {
	upper := strings.ToUpper(code)
	if !countryCode.MatchString(upper) {
		return nil
	}
	return &upper
}
