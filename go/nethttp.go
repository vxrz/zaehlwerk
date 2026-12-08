package zaehlwerk

import (
	"bufio"
	"context"
	"errors"
	"net"
	"net/http"
	"strings"
)

// The net/http adapter (decision 0005): it maps a request to the core,
// reads the route template from the router, and holds no behaviour of its
// own. chi and echo run on net/http, so they use it too; see the guide.

// MiddlewareOption changes how Middleware finds the route template.
type MiddlewareOption func(*middleware)

// WithRoute names a function that returns the route template of a finished
// request, for a router that does not set http.Request.Pattern. It is
// called after the host's handler has answered, with the request that
// handler saw, and returns the template with :name parameters
// ("/orders/:id"), or "" for a request that matched no route. Use
// RouteFromPattern for a ServeMux pattern and RouteFromChi for a chi one.
func WithRoute(route func(r *http.Request) string) MiddlewareOption {
	return func(m *middleware) { m.route = route }
}

type routeKey struct{}

// routeHolder lets a handler or inner middleware name the template.
type routeHolder struct{ route string }

// SetRoute names the route template of the request whose context ctx is,
// for a router that only the handler can ask: an echo middleware calls
// SetRoute(c.Request().Context(), c.Path()). It does nothing outside a
// request that Middleware wraps. It must be called from the goroutine that
// serves the request, before the host's handler returns, and it wins over
// WithRoute and the request's Pattern.
func SetRoute(ctx context.Context, route string) {
	if h, ok := ctx.Value(routeKey{}).(*routeHolder); ok {
		h.route = route
	}
}

type middleware struct {
	z     *Zaehlwerk
	route func(r *http.Request) string
}

// Middleware is the net/http adapter. Put it around the whole application
// (an http.ServeMux, or with chi as its first Use; see the guide):
//
//   - a request to BasePath or below goes to Handler: the HTTP API, the
//     collector and the dashboard, with the request's own *http.Request
//     for Authorize and Identify;
//   - any other request goes to the host's handler with the request
//     stored in its context, so Track finds the visitor there. When the
//     handler has answered, the request is passed to Record with the route
//     template, the status and the response's Content-Type. The raw path
//     is never passed on. What counts as a view is decided by Record.
//
// The route template is the first of SetRoute, WithRoute and the request's
// Pattern (set by http.ServeMux), converted by RouteFromPattern. A request
// that matched no route is not recorded. If recording fails, the response
// is not affected: a "record_failed" warning goes to Config.OnWarning
// (none once the instance is closed). Record runs on the request's
// goroutine after the host's handler has returned.
//
// The mount is decided on the path as sent, before the host's router has
// seen it, so it is exact where http.ServeMux is not: "//", ".." and "/./"
// under BasePath reach Handler and answer 404 instead of the 301 redirect
// that a ServeMux sends for them. With BasePath "/" only the paths Handler
// serves are mounted; every other request is the host's.
func (z *Zaehlwerk) Middleware(opts ...MiddlewareOption) func(http.Handler) http.Handler {
	m := &middleware{z: z}
	for _, o := range opts {
		o(m)
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { m.serve(next, w, r) })
	}
}

func (m *middleware) serve(next http.Handler, w http.ResponseWriter, r *http.Request) {
	h := m.z.Handler().(*httpHandler)
	if h.mounted(r.URL.EscapedPath()) {
		h.ServeHTTP(w, r)
		return
	}
	holder := &routeHolder{}
	ctx := context.WithValue(r.Context(), routeKey{}, holder)
	// The request the host sees is a copy: http.ServeMux sets Pattern on
	// the one it is given, so the template is read from this one.
	r2 := r.WithContext(ctx)
	r2 = r2.WithContext(WithRequest(ctx, Request{Headers: r2.Header, RemoteAddress: r2.RemoteAddr, Request: r2}))
	rec := &statusWriter{ResponseWriter: w}
	next.ServeHTTP(rec, r2)
	rec.finish()

	route := holder.route
	if route == "" && m.route != nil {
		route = m.route(r2)
	}
	if route == "" {
		route = RouteFromPattern(r2.Pattern)
	}
	_, err := m.z.Record(context.WithoutCancel(r2.Context()), RecordInput{
		Method:        r.Method,
		Route:         route,
		Status:        rec.status,
		ContentType:   rec.contentType,
		Headers:       r.Header,
		RemoteAddress: r.RemoteAddr,
		Request:       r2,
	})
	if err != nil && !errors.Is(err, ErrClosed) {
		m.z.warn(Warning{Code: "record_failed", Err: err,
			Message: "Zählwerk: a view could not be recorded: " + err.Error()})
	}
}

// mounted reports whether an escaped path belongs to Handler: BasePath or
// below, or, for BasePath "/", one of the paths Handler serves.
func (h *httpHandler) mounted(path string) bool {
	if h.prefix == "" {
		if h.coll != nil && path == "/collect" {
			return true
		}
		_, dash := h.dash.paths[path]
		_, api := h.paths[path]
		return dash || api
	}
	return path == h.prefix || strings.HasPrefix(path, h.prefix+"/")
}

// RouteFromPattern turns an http.ServeMux pattern, as http.Request.Pattern
// has it, into the spec's route template: the method and host are dropped,
// {name} becomes :name, {name...} and a trailing slash (a subtree) become
// *, and {$} becomes the path it ends, with its trailing slash: "/a/{$}"
// is "/a/", a template the collector's rules accept (spec "Collector")
// and not the same as "/a". "GET /orders/{id}" is "/orders/:id",
// "/files/{path...}" and "/files/" are "/files/*", "/{$}" is "/". It
// returns "" for "" and for a pattern with no path. For a chi pattern use
// RouteFromChi: the two routers differ on "/" and on a trailing slash.
//
// A pattern that is only a subtree ("/") gives "/*", which Record does not
// record, as for any route that is only a catch-all.
func RouteFromPattern(pattern string) string {
	if i := strings.IndexAny(pattern, " \t"); i >= 0 {
		pattern = strings.TrimLeft(pattern[i:], " \t")
	}
	i := strings.IndexByte(pattern, '/')
	if i < 0 {
		return ""
	}
	segments := strings.Split(pattern[i:], "/") // drops a host
	last := len(segments) - 1
	for n, s := range segments {
		switch {
		case s == "{$}" && n == last:
			segments[n] = ""
		case s == "" && n == last && n > 0:
			segments[n] = "*" // a subtree
		case len(s) > 2 && s[0] == '{' && s[len(s)-1] == '}':
			name := s[1 : len(s)-1]
			if strings.HasSuffix(name, "...") {
				segments[n] = "*"
				continue
			}
			segments[n] = ":" + name
		}
	}
	out := strings.Join(segments, "/")
	if out == "" {
		return "/"
	}
	return out
}

// RouteFromChi turns a chi route pattern, as chi.RouteContext(ctx).
// RoutePattern() has it, into the spec's route template. chi matches a
// pattern exactly, so "/" is "/" (the home page) and a trailing slash stays
// ("/files/" is "/files/"). {name} and {name:regexp} become :name; the
// regular expression may contain "/" and braces. A last segment * stays *
// ("/files/*" is "/files/*"). It returns "" for "".
func RouteFromChi(pattern string) string {
	var out strings.Builder
	depth, start := 0, 0 // start is the index of the outermost {
	for i := 0; i < len(pattern); i++ {
		switch c := pattern[i]; {
		case c == '{':
			if depth == 0 {
				start = i
			}
			depth++
		case c == '}' && depth > 0:
			depth--
			if depth == 0 {
				name, _, _ := strings.Cut(pattern[start+1:i], ":")
				out.WriteString(":" + strings.TrimSpace(name))
			}
		case depth == 0:
			out.WriteByte(c)
		}
	}
	return out.String()
}

// statusWriter keeps what Record needs of the response: the status and
// the Content-Type as they were when the header was sent. It passes
// everything through, and offers Flush, Hijack and Unwrap so that streaming
// and upgrades keep working.
type statusWriter struct {
	http.ResponseWriter
	status      int
	contentType string
	wrote       bool
}

func (w *statusWriter) WriteHeader(code int) {
	// Informational responses come before the real one.
	if code >= 100 && code <= 199 && code != http.StatusSwitchingProtocols {
		w.ResponseWriter.WriteHeader(code)
		return
	}
	if !w.wrote {
		w.wrote = true
		w.status = code
		w.contentType = w.Header().Get("Content-Type")
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if !w.wrote {
		w.wrote = true
		w.status = http.StatusOK
		w.contentType = w.Header().Get("Content-Type")
		// net/http sniffs the type of a body that has none; so do we.
		if w.contentType == "" && w.Header().Get("Content-Encoding") == "" && len(b) > 0 {
			w.contentType = http.DetectContentType(b)
		}
	}
	return w.ResponseWriter.Write(b)
}

// finish gives a handler that wrote nothing the status net/http sends.
func (w *statusWriter) finish() {
	if !w.wrote {
		w.wrote = true
		w.status = http.StatusOK
		w.contentType = w.Header().Get("Content-Type")
	}
}

// Flush sends the header and the buffered body, as http.Flusher does.
func (w *statusWriter) Flush() {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	_ = http.NewResponseController(w.ResponseWriter).Flush()
}

// Hijack hands over the connection, as http.Hijacker does.
func (w *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return http.NewResponseController(w.ResponseWriter).Hijack()
}

// Unwrap lets http.ResponseController reach the server's writer.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
