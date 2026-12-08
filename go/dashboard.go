package zaehlwerk

import (
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"sort"
	"strings"
	"sync"

	"github.com/vxrz/zaehlwerk/go/internal/assets"
)

// The dashboard's own paths under the base path (spec "Dashboard"): the
// page, the prebuilt bundle, the theme and the redirect to the page. They
// are public static files; the data stays behind Authorize. Only these
// exact paths are served, never a file chosen by the request.

type dashboardFile int

const (
	filePage dashboardFile = iota + 1
	fileScript
	fileTheme
	fileRedirect
)

// bundleName is the dashboard bundle inside the embedded assets.
const bundleName = "zaehlwerk-dashboard.js"

const contentSecurityPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

type asset struct{ body, contentType, etag string }

func newAsset(body, contentType string) *asset {
	sum := sha256.Sum256([]byte(body))
	return &asset{body: body, contentType: contentType,
		etag: `"` + base64.RawURLEncoding.EncodeToString(sum[:])[:32] + `"`}
}

type dashboard struct {
	prefix string
	page   string
	theme  *asset
	paths  map[string]dashboardFile

	// read gets the bundle from the embedded assets.
	read   func(name string) ([]byte, error)
	mu     sync.Mutex
	bundle *asset
}

func newDashboard(basePath string, cfg *Dashboard) *dashboard {
	d := &dashboard{prefix: basePath, read: assets.Read}
	if basePath == "/" {
		d.prefix = ""
	}
	if cfg == nil {
		cfg = &Dashboard{}
	}
	if len(cfg.Theme) > 0 {
		d.theme = newAsset(themeCSS(cfg.Theme), "text/css; charset=utf-8")
	}
	d.page = pageHTML(cfg, d.theme != nil)
	d.paths = map[string]dashboardFile{d.prefix + "/": filePage, d.prefix + "/dashboard.js": fileScript}
	if d.theme != nil {
		d.paths[d.prefix+"/theme.css"] = fileTheme
	}
	if d.prefix != "" {
		d.paths[d.prefix] = fileRedirect
	}
	return d
}

var htmlEscapes = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;")

// escapeHTML escapes text for HTML content and double-quoted attribute
// values.
func escapeHTML(s string) string { return htmlEscapes.Replace(s) }

// pageHTML is the page: no inline script or style, relative URLs only.
func pageHTML(cfg *Dashboard, theme bool) string {
	locale := cfg.Locale
	if locale == "" {
		locale = "en"
	}
	title := cfg.Title
	if title == "" {
		title = "Analytics"
	}
	title = escapeHTML(title)
	noscript := "This dashboard needs JavaScript."
	if locale == "de" {
		noscript = "Dieses Dashboard braucht JavaScript."
	}
	lines := []string{
		"<!doctype html>",
		`<html lang="` + locale + `">`,
		"<head>",
		`<meta charset="utf-8">`,
		`<meta name="viewport" content="width=device-width, initial-scale=1">`,
		`<meta name="color-scheme" content="light dark">`,
		"<title>" + title + "</title>",
	}
	if theme {
		lines = append(lines, `<link rel="stylesheet" href="theme.css">`)
	}
	lines = append(lines,
		`<script type="module" src="dashboard.js"></script>`,
		"</head>",
		"<body>",
		`<zaehlwerk-dashboard api="api/v1" heading="`+title+`" locale="`+locale+`" sync-url></zaehlwerk-dashboard>`,
		"<noscript>"+noscript+"</noscript>",
		"</body>",
		"</html>",
		"")
	return strings.Join(lines, "\n")
}

// themeCSS is dashboard.theme as custom properties, in key order (a Go
// map has no order of its own); the values were checked at start-up.
func themeCSS(theme map[string]string) string {
	keys := make([]string, 0, len(theme))
	for k := range theme {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	lines := make([]string, len(keys))
	for i, k := range keys {
		lines[i] = "  " + k + ": " + theme[k] + ";"
	}
	return "zaehlwerk-dashboard {\n" + strings.Join(lines, "\n") + "\n}\n"
}

// bundleAsset reads the embedded bundle once, on the first request for it;
// nil when this build has none (a source checkout where
// scripts/sdk-assets.sh has not run), and it is looked for again next time.
func (d *dashboard) bundleAsset() *asset {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.bundle == nil {
		b, err := d.read(bundleName)
		if err != nil {
			return nil
		}
		d.bundle = newAsset(string(b), "text/javascript; charset=utf-8")
	}
	return d.bundle
}

// etagMatches is If-None-Match naming etag (weak comparison, RFC 9110 13.1.2).
func etagMatches(header, etag string) bool {
	for _, t := range strings.Split(header, ",") {
		t = strings.TrimPrefix(jsTrim(t), "W/")
		if t == "*" || t == etag {
			return true
		}
	}
	return false
}

func serveAsset(w http.ResponseWriter, r *http.Request, a *asset) {
	h := w.Header()
	h.Set("Etag", a.etag)
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Content-Type-Options", "nosniff")
	if inm := r.Header.Values("If-None-Match"); len(inm) > 0 && etagMatches(strings.Join(inm, ", "), a.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h.Set("Content-Type", a.contentType)
	_, _ = w.Write([]byte(a.body))
}

// serve answers a dashboard path; the handler has applied the method and
// Close rules.
func (d *dashboard) serve(w http.ResponseWriter, r *http.Request, f dashboardFile) {
	h := w.Header()
	switch f {
	case filePage:
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		_, _ = w.Write([]byte(d.page))
	case fileScript:
		if a := d.bundleAsset(); a != nil {
			serveAsset(w, r, a)
			return
		}
		writeJSON(w, http.StatusInternalServerError, `{"error":"dashboard_missing"}`)
	case fileTheme:
		serveAsset(w, r, d.theme)
	case fileRedirect:
		// The query is kept as it came, written as the URL standard
		// writes it, so no byte of it can end a header line.
		loc := d.prefix + "/"
		if r.URL.RawQuery != "" {
			loc += "?" + queryEncode(r.URL.RawQuery)
		}
		h.Set("Location", loc)
		w.WriteHeader(http.StatusPermanentRedirect)
	}
}
