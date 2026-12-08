package zaehlwerk

import (
	"net/http"
	"net/netip"
	"regexp"
	"strings"
)

var (
	bracketedAddr = regexp.MustCompile(`^\[([^\]]+)\](?::\d+)?$`)
	v4WithPort    = regexp.MustCompile(`^(\d{1,3}(?:\.\d{1,3}){3}):\d+$`)
)

// isIP reports 4 or 6 for an IP address as Node's net.isIP reads it, 0
// otherwise.
func isIP(s string) int {
	a, err := netip.ParseAddr(s)
	switch {
	case err != nil:
		return 0
	case a.Is4():
		return 4
	}
	return 6
}

// normalizeIP is one address as the hash sees it: lower case, without
// brackets, port or IPv4-mapped prefix; "" for anything that is not an IP
// address.
func normalizeIP(ip string) string {
	s := strings.ToLower(strings.TrimSpace(ip))
	if m := bracketedAddr.FindStringSubmatch(s); m != nil {
		s = m[1]
	}
	if m := v4WithPort.FindStringSubmatch(s); m != nil {
		s = m[1]
	}
	if strings.HasPrefix(s, "::ffff:") && isIP(s[7:]) == 4 {
		s = s[7:]
	}
	if isIP(s) == 0 {
		return ""
	}
	return s
}

// clientIP is the client address. The chain is the X-Forwarded-For
// addresses followed by the connection's. With a hop count the client is
// that many places from the end; with a list of proxies it is the last
// address not in the list. Without trust the header is ignored. It
// returns "" when there is no usable address.
func clientIP(forwardedFor, remoteAddress string, trust *TrustProxy) string {
	remote := normalizeIP(remoteAddress)
	if trust == nil || forwardedFor == "" || remote == "" {
		return remote
	}
	var chain []string
	for _, part := range strings.Split(forwardedFor, ",") {
		if a := normalizeIP(part); a != "" {
			chain = append(chain, a)
		}
	}
	chain = append(chain, remote)
	if trust.Addresses == nil {
		// Fewer addresses than hops: the request did not come through the
		// proxies, so the header is the client's own claim.
		i := len(chain) - 1 - trust.Hops
		if i < 0 {
			return remote
		}
		return chain[i]
	}
	proxies := map[string]bool{}
	for _, p := range trust.Addresses {
		proxies[normalizeIP(p)] = true
	}
	for i := len(chain) - 1; i >= 0; i-- {
		if !proxies[chain[i]] {
			return chain[i]
		}
	}
	return chain[0]
}

var htmlContentType = regexp.MustCompile(`(?i)^\s*text/html\b`)

func isPrefetch(h http.Header) bool {
	purpose := h.Get("Sec-Purpose")
	if purpose == "" {
		purpose = h.Get("Purpose")
	}
	return strings.Contains(strings.ToLower(purpose), "prefetch") || len(h.Values("Next-Router-Prefetch")) > 0
}

// isView reports whether a finished request counts as a page view under
// the views setting ("html", "all", "none" or "host_rule").
func isView(r RecordInput, views string, rule func(RecordInput) bool) bool {
	if views == "none" {
		return false
	}
	if !strings.EqualFold(r.Method, "GET") || isPrefetch(r.Headers) {
		return false
	}
	if r.Status < 200 || r.Status > 299 {
		return false
	}
	switch views {
	case "all":
		return true
	case "html":
		return htmlContentType.MatchString(r.ContentType)
	}
	return rule(r)
}

// catchAll matches a segment that matches the rest of the path: `*`,
// `{*splat}`, `:path(*)`, `[...slug]`.
var catchAll = regexp.MustCompile(`^(\*\w*|\{\*\w*\}|:\w+(\(\.?\*\)|\*)|\[\[?\.\.\.\w+\]\]?)$`)

// recordedRoute is the template to record: a route that is only a
// catch-all is "" (not recorded); a catch-all after a fixed prefix becomes
// the prefix and `*`.
func recordedRoute(route string) string {
	segments := strings.Split(route, "/")
	last := len(segments) - 1
	if !catchAll.MatchString(segments[last]) {
		return route
	}
	prefix := strings.Join(segments[:last], "/")
	if prefix == "" {
		return ""
	}
	return prefix + "/*"
}

// isExcluded applies routes.exclude: a template, or a prefix ending in *.
func isExcluded(route string, exclude []string) bool {
	for _, p := range exclude {
		if strings.HasSuffix(p, "*") {
			if strings.HasPrefix(route, p[:len(p)-1]) {
				return true
			}
		} else if route == p {
			return true
		}
	}
	return false
}

// Crawlers, link previews, monitors, headless browsers and HTTP libraries.
var botPattern = regexp.MustCompile(`(?i)\bbot\b|bot/|crawl|spider|slurp|scrape|archiver|facebookexternalhit|embedly|preview|headless|lighthouse|pingdom|uptime|monitor|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|java/|curl/|wget/|libwww|axios/|node-fetch|undici|postman`)

// isBot reports known bots and crawlers, by user agent.
func isBot(userAgent string) bool { return botPattern.MatchString(userAgent) }
