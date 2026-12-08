package zaehlwerk

import (
	queue "container/list"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

const (
	// CollectBodyLimit is the default largest beacon body in bytes.
	CollectBodyLimit = 1024
	// CollectRateLimit is the default number of beacons per client address
	// and minute, per process.
	CollectRateLimit = 60

	collectWindowMS = 60_000
	// At most this many addresses are tracked per bucket map; the oldest
	// window gives way.
	collectMaxKeys = 10_000
	// The longest RateLimitKey that counts; a longer one is no key.
	collectMaxHostKey = 256

	maxRoute    = 200
	maxSegments = 16
)

var (
	paramSegment   = regexp.MustCompile(`^:[A-Za-z_][A-Za-z0-9_]*$`)
	literalSegment = regexp.MustCompile(`^[A-Za-z0-9._~!$&'()*+,;=:-]+$`)
	digitsSegment  = regexp.MustCompile(`^[0-9]+$`)
	uuidSegment    = regexp.MustCompile(`(?i)^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$`)
	longHex        = regexp.MustCompile(`(?i)^[0-9a-f]{16,}$`)
	contentTypeOK  = regexp.MustCompile(`^(text/plain|application/json)$`)
)

// IsRouteTemplate reports whether route looks like a route template (spec
// "Collector"): it starts with /, has at most 200 characters and 16
// segments, writes parameters only as :name, has no query, fragment, @, %
// or white space, and no segment that looks like a value (only digits, a
// UUID, 16 or more hex digits). * is allowed only as the last segment.
//
// It is the rule the collector applies to every beacon, exported so a
// host can check its Collector.Routes list at build time. It does not
// check the allow-list itself.
func IsRouteTemplate(route string) bool {
	if utf16Len(route) > maxRoute || !strings.HasPrefix(route, "/") {
		return false
	}
	if strings.ContainsAny(route, "?#@%") || hasJSSpace(route) {
		return false
	}
	if route == "/" {
		return true
	}
	segments := strings.Split(route[1:], "/")
	if len(segments) > maxSegments {
		return false
	}
	for i, s := range segments {
		last := i == len(segments)-1
		switch {
		case s == "":
			if !last || i == 0 { // a trailing slash
				return false
			}
		case s == "*":
			if !last {
				return false
			}
		case strings.HasPrefix(s, ":"):
			if !paramSegment.MatchString(s) {
				return false
			}
		case !literalSegment.MatchString(s):
			return false
		case digitsSegment.MatchString(s) || uuidSegment.MatchString(s) || longHex.MatchString(s):
			return false
		}
	}
	return true
}

// allowedRoute applies the allow-list; a panicking rule rejects.
func allowedRoute(route string, c *CollectorConfig) (ok bool) {
	switch {
	case c.RoutesFunc != nil:
		defer func() {
			if recover() != nil {
				ok = false
			}
		}()
		return c.RoutesFunc(route)
	case c.Routes != nil:
		for _, r := range c.Routes {
			if r == route {
				return true
			}
		}
		return false
	}
	return true
}

// beacon is the body { route, referrer }.
type beacon struct{ route, referrer string }

// parseBeacon reads the body as JSON.parse would: an object with a string
// route, and a string, null or missing referrer, and no other key.
func parseBeacon(text string) (beacon, bool) {
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	tree, err := decodeOrdered(dec)
	if err != nil {
		return beacon{}, false
	}
	// Anything after the value but white space is not JSON.
	if _, err := dec.Token(); err != io.EOF {
		return beacon{}, false
	}
	obj, ok := tree.(*orderedObject)
	if !ok {
		return beacon{}, false
	}
	// Of a repeated key the last wins, as in JSON.parse.
	last := map[string]any{}
	for i, k := range obj.keys {
		if k != "route" && k != "referrer" {
			return beacon{}, false
		}
		last[k] = obj.vals[i]
	}
	route, ok := last["route"].(string)
	if !ok {
		return beacon{}, false
	}
	switch v := last["referrer"].(type) {
	case nil:
		return beacon{route: route}, true
	case string:
		return beacon{route: route, referrer: v}, true
	}
	return beacon{}, false
}

// rateLimiter is fixed one-minute windows per key, in memory. Keys are
// held only until their window ends and never stored.
type rateLimiter struct {
	limit, maxKeys int
	mu             sync.Mutex
	order          *queue.List // windows by start, oldest first
	windows        map[string]*queue.Element
}

type window struct {
	key        string
	start      int64
	count      int
	registered bool
}

func newRateLimiter(limit, maxKeys int) *rateLimiter {
	return &rateLimiter{limit: limit, maxKeys: maxKeys, order: queue.New(), windows: map[string]*queue.Element{}}
}

// take counts one request; it returns the seconds to wait when the key is
// over the limit, else 0.
func (l *rateLimiter) take(key string, now int64) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	for e := l.order.Front(); e != nil; e = l.order.Front() {
		w := e.Value.(*window)
		if now-w.start < collectWindowMS {
			break
		}
		l.order.Remove(e)
		delete(l.windows, w.key)
	}
	if e, ok := l.windows[key]; ok {
		w := e.Value.(*window)
		w.count++
		if w.count <= l.limit {
			return 0
		}
		wait := (w.start + collectWindowMS - now + 999) / 1000
		return int(max(1, wait))
	}
	// Bounded memory: under a flood of new keys the oldest window gives way.
	if len(l.windows) >= l.maxKeys {
		if e := l.order.Front(); e != nil {
			delete(l.windows, e.Value.(*window).key)
			l.order.Remove(e)
		}
	}
	l.windows[key] = l.order.PushBack(&window{key: key, start: now, count: 1})
	return 0
}

// readLimited reads the body up to limit bytes; ok is false when it is
// longer, and the rest is not read.
func readLimited(w http.ResponseWriter, r *http.Request, limit int) (string, bool) {
	if r.ContentLength > int64(limit) {
		return "", false
	}
	if r.Body == nil || r.Body == http.NoBody {
		return "", true
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, int64(limit)))
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		return "", false
	}
	if err != nil {
		// A body that breaks off is not a beacon.
		return "", true
	}
	return decodeUTF8(b), true
}

// ownHosts are the hosts a same-origin page may have, as originOf compares
// them: the request's own host, and behind a trusted proxy the hosts it
// forwarded, each without the port its scheme makes the default.
func ownHosts(r *http.Request, trust bool) []string {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if trust {
		if p := strings.ToLower(jsTrim(strings.Split(strings.Join(r.Header.Values("X-Forwarded-Proto"), ","), ",")[0])); p == "https" || p == "http" {
			scheme = p
		}
	}
	var out []string
	if h, ok := normalHost(r.Host, scheme); ok {
		out = append(out, h)
	}
	if trust {
		for _, f := range strings.Split(strings.Join(r.Header.Values("X-Forwarded-Host"), ","), ",") {
			if h, ok := normalHost(jsTrim(f), scheme); ok {
				out = append(out, h)
			}
		}
	}
	return out
}

var defaultPorts = map[string]int{"http": 80, "https": 443, "ws": 80, "wss": 443, "ftp": 21}

// normalHost writes host[:port] as a URL host: lower case, and without
// the port that is the scheme's default. The port is ASCII digits and at
// most 65535, or the host is no host.
func normalHost(hostport, scheme string) (string, bool) {
	host, port := hostport, ""
	if strings.HasPrefix(hostport, "[") {
		end := strings.Index(hostport, "]")
		if end < 0 {
			return "", false
		}
		host = hostport[:end+1]
		rest := hostport[end+1:]
		switch {
		case rest == "":
		case strings.HasPrefix(rest, ":"):
			port = rest[1:]
		default:
			return "", false
		}
	} else if i := strings.LastIndex(hostport, ":"); i >= 0 {
		host, port = hostport[:i], hostport[i+1:]
		if strings.Contains(host, ":") {
			return "", false
		}
	}
	if host == "" || strings.ContainsAny(host, "/?#@ \t\r\n\\") {
		return "", false
	}
	host = strings.ToLower(host)
	if port == "" {
		return host, true
	}
	n := 0
	for i := 0; i < len(port); i++ {
		if port[i] < '0' || port[i] > '9' {
			return "", false
		}
		if n = n*10 + int(port[i]-'0'); n > 65535 {
			return "", false
		}
	}
	if d, ok := defaultPorts[scheme]; ok && d == n {
		return host, true
	}
	return host + ":" + strconv.Itoa(n), true
}

// originHost is the host of an Origin header as a URL has it, or false
// when it is no URL with a host.
func originHost(origin string) (string, bool) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", false
	}
	return normalHost(u.Host, strings.ToLower(u.Scheme))
}

// originOf decides whether a browser request comes from the page's own
// origin, or from one on the allow-list (returned, so the response can
// name it). Sec-Fetch-Site: same-origin is the browser's own verdict and
// wins. Without it, Origin is compared by host with the request's own
// (and, behind a trusted proxy, forwarded) host, so a TLS-terminating proxy
// does not make the page look foreign. A request with neither header is
// not from a browser and passes: it could forge either.
func originOf(r *http.Request, origins []string, hosts []string) (ok bool, cors string) {
	originVals, siteVals := r.Header.Values("Origin"), r.Header.Values("Sec-Fetch-Site")
	origin, site := strings.Join(originVals, ", "), strings.Join(siteVals, ", ")
	hasOrigin, hasSite := len(originVals) > 0, len(siteVals) > 0
	if site == "same-origin" {
		return true, ""
	}
	if hasOrigin && origin != "null" {
		for _, o := range origins {
			if o == origin {
				return true, origin
			}
		}
		if hasSite && site != "none" {
			return false, ""
		}
		host, valid := originHost(origin)
		if !valid {
			return false, ""
		}
		for _, h := range hosts {
			if h == host {
				return true, ""
			}
		}
		return false, ""
	}
	if !hasSite || site == "none" {
		return true, ""
	}
	return false, ""
}

// collector is POST <basePath>/collect (spec "Collector"): public, not
// behind Authorize.
type collector struct {
	z       *Zaehlwerk
	cfg     *CollectorConfig
	origins []string
	limit   int
	// With a host key the key bucket decides first and the address only
	// bounds one abusive client whose key can rotate.
	keyLimiter, addressLimiter, ceilingLimiter *rateLimiter
}

func newCollector(z *Zaehlwerk, c *CollectorConfig) *collector {
	perKey := c.RateLimit
	if perKey == 0 {
		perKey = CollectRateLimit
	}
	ceiling := c.RateLimitPerAddress
	if ceiling == 0 {
		ceiling = perKey * 10
	}
	limit := c.BodyLimit
	if limit == 0 {
		limit = CollectBodyLimit
	}
	return &collector{z: z, cfg: c, origins: c.Origins, limit: limit,
		keyLimiter: newRateLimiter(perKey, collectMaxKeys), addressLimiter: newRateLimiter(perKey, collectMaxKeys),
		ceilingLimiter: newRateLimiter(ceiling, collectMaxKeys)}
}

// hostKey is the host's rate-limit key; "" when there is none or the
// callback panics (silently: the address alone limits, never the key).
func (c *collector) hostKey(r *http.Request) (key string) {
	if c.cfg.RateLimitKey == nil {
		return ""
	}
	defer func() {
		if recover() != nil {
			key = ""
		}
	}()
	key = c.cfg.RateLimitKey(r)
	if utf16Len(key) > collectMaxHostKey {
		return ""
	}
	return key
}

// reply writes a collector answer: no store, JSON when there is a body.
func reply(w http.ResponseWriter, status int, body string, headers http.Header) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	if body != "" {
		h.Set("Content-Type", "application/json; charset=utf-8")
	}
	for k, v := range headers {
		h[k] = v
	}
	w.WriteHeader(status)
	if body != "" {
		_, _ = io.WriteString(w, body)
	}
}

func (c *collector) serve(w http.ResponseWriter, r *http.Request) {
	z := c.z
	ok, allowed := originOf(r, c.origins, ownHosts(r, z.cfg.TrustProxy != nil))
	cors := http.Header{}
	switch {
	case ok && allowed != "" && safeHeaderValue(allowed):
		cors.Set("Access-Control-Allow-Origin", allowed)
		cors.Set("Vary", "origin")
	case len(c.origins) > 0:
		cors.Set("Vary", "origin")
	}
	if r.Method == http.MethodOptions {
		if !ok || allowed == "" {
			reply(w, http.StatusForbidden, `{"error":"forbidden_origin"}`, nil)
			return
		}
		cors.Set("Access-Control-Allow-Methods", "POST")
		cors.Set("Access-Control-Allow-Headers", "content-type")
		cors.Set("Access-Control-Max-Age", "86400")
		reply(w, http.StatusNoContent, "", cors)
		return
	}
	if r.Method != http.MethodPost {
		allow := "POST"
		if len(c.origins) > 0 {
			allow = "POST, OPTIONS"
		}
		reply(w, http.StatusMethodNotAllowed, `{"error":"method_not_allowed"}`, http.Header{"Allow": {allow}})
		return
	}
	if !ok {
		reply(w, http.StatusForbidden, `{"error":"forbidden_origin"}`, nil)
		return
	}
	key := c.hostKey(r)
	address := clientIP(strings.Join(r.Header.Values("X-Forwarded-For"), ", "), r.RemoteAddr, z.cfg.TrustProxy)
	now := z.now()
	// With a key, the key bucket decides first: a refused request is not
	// counted in the address ceiling, so one noisy key cannot drain it.
	var wait int
	if key != "" {
		if wait = c.keyLimiter.take(key, now); wait == 0 {
			wait = c.ceilingLimiter.take(address, now)
		}
	} else {
		wait = c.addressLimiter.take(address, now)
	}
	if wait > 0 {
		cors.Set("Retry-After", strconv.Itoa(wait))
		reply(w, http.StatusTooManyRequests, `{"error":"rate_limited"}`, cors)
		return
	}
	if !contentTypeOK.MatchString(mediaType(strings.Join(r.Header.Values("Content-Type"), ", "))) {
		reply(w, http.StatusUnsupportedMediaType, `{"error":"unsupported_media_type"}`, cors)
		return
	}
	text, within := readLimited(w, r, c.limit)
	if !within {
		reply(w, http.StatusRequestEntityTooLarge, `{"error":"payload_too_large"}`, cors)
		return
	}
	b, parsed := parseBeacon(text)
	reason := ""
	switch {
	case !parsed:
		reason = "malformed"
	case !IsRouteTemplate(b.route):
		reason = "invalid_route"
	case !allowedRoute(b.route, c.cfg):
		reason = "unknown_route"
	}
	if reason != "" {
		// Counted without content: the route is never kept.
		if err := z.store.bumpMeta(r.Context(), "collector_rejected/"+z.r.app, 1, now); err != nil {
			c.fail(w, err, cors)
			return
		}
		reply(w, http.StatusBadRequest, `{"error":"invalid_beacon","reason":`+jsString(reason)+`}`, cors)
		return
	}
	// The page's own Referer header is the raw URL of the page: only the
	// beacon's referrer field (the external referrer) is used.
	if err := c.record(r, b, now); err != nil {
		c.fail(w, err, cors)
		return
	}
	reply(w, http.StatusNoContent, "", cors)
}

// record records a valid beacon like a server view. A failure, or a panic
// in a host callback such as Identify, is an error for the caller to
// report.
func (c *collector) record(r *http.Request, b beacon, now int64) (err error) {
	defer func() {
		if rec := recover(); rec != nil {
			if rec == http.ErrAbortHandler {
				panic(rec)
			}
			err = fmt.Errorf("panic: %v", rec)
		}
	}()
	_, err = c.z.view(r.Context(), b.route, Request{Headers: r.Header, RemoteAddress: r.RemoteAddr, Request: r}, b.referrer, now)
	return err
}

// mediaType is the Content-Type up to its parameters, lower case, or ""
// when what follows the type is not a parameter list.
func mediaType(v string) string {
	v = strings.ToLower(v)
	t, _, found := strings.Cut(v, ";")
	if !found {
		return jsTrimRight(v)
	}
	return jsTrimRight(t)
}

func jsTrimRight(s string) string { return strings.TrimRightFunc(s, isJSSpace) }

// fail reports a beacon that could not be recorded to OnWarning
// (record_failed) and answers 500.
func (c *collector) fail(w http.ResponseWriter, err error, cors http.Header) {
	c.z.warn(Warning{Code: "record_failed", Err: err,
		Message: fmt.Sprintf("Zählwerk: a beacon could not be recorded: %v", err)})
	reply(w, http.StatusInternalServerError, `{"error":"internal"}`, cors)
}

// safeHeaderValue is false for a value that could end a header line.
func safeHeaderValue(v string) bool {
	return !strings.ContainsAny(v, "\r\n\x00")
}
