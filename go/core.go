package zaehlwerk

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Zaehlwerk records views and events into the host's database. It is
// safe for concurrent use.
type Zaehlwerk struct {
	cfg      Config
	r        *resolved
	store    *Store
	now      func() int64
	ic       IngestContext
	noPerson map[string]bool

	warnOnce sync.Once
}

// RecordResult says whether Record stored a view, and if not, why.
type RecordResult struct {
	Recorded bool
	// Reason is "not_a_view", "no_route", "catch_all", "excluded", "bot"
	// or "day_closed" when Recorded is false.
	Reason string
}

// Request is the part of a request that identifies the person behind a
// Track call.
type Request struct {
	// Headers are the request headers (User-Agent, X-Forwarded-For).
	Headers http.Header
	// RemoteAddress is the connection's address.
	RemoteAddress string
	// Request is the host's own request object, passed to Config.Identify.
	Request any
}

type requestKey struct{}

// WithRequest returns a context that carries the request a later Track
// call reads the person from.
func WithRequest(ctx context.Context, r Request) context.Context {
	return context.WithValue(ctx, requestKey{}, r)
}

// New validates cfg, opens the store on cfg.Database and applies pending
// migrations.
func New(ctx context.Context, cfg Config) (*Zaehlwerk, error) {
	r, err := resolveConfig(cfg)
	if err != nil {
		return nil, err
	}
	if cfg.Database == nil {
		return nil, bad("database", "is required")
	}
	if !cfg.Dialect.valid() {
		return nil, bad("dialect", `must be "sqlite" or "postgres"`)
	}
	now := cfg.Now
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	store, err := NewStore(NewExecutor(cfg.Database, cfg.Dialect), cfg.Dialect, r.tablePrefix, now)
	if err != nil {
		return nil, err
	}
	if _, err := store.Migrate(ctx); err != nil {
		return nil, err
	}
	z := &Zaehlwerk{cfg: cfg, r: r, store: store, now: now, noPerson: map[string]bool{}}
	for _, n := range r.noPerson {
		z.noPerson[n] = true
	}
	z.ic = IngestContext{Profile: r.profile, App: r.app, Props: r.props, Salts: store}
	if cfg.Country != nil {
		z.ic.Country = cfg.Country
	}
	return z, nil
}

func (z *Zaehlwerk) warn(w Warning) {
	if z.cfg.OnWarning != nil {
		z.cfg.OnWarning(w)
		return
	}
	log.Printf("%s", w.Message)
}

func (z *Zaehlwerk) identity(req Request, has bool) Identity {
	if !has {
		return Identity{}
	}
	forwarded := strings.Join(req.Headers.Values("X-Forwarded-For"), ", ")
	if forwarded != "" && z.cfg.TrustProxy == nil {
		z.warnOnce.Do(func() {
			z.warn(Warning{
				Code:    "forwarded_for_ignored",
				Message: "Zählwerk: an X-Forwarded-For header arrived but TrustProxy is off; every client behind the proxy counts as the proxy. Set TrustProxy to the number of proxy hops or their addresses.",
			})
		})
	}
	var userID string
	if z.cfg.Identify != nil && z.r.identify {
		userID = z.cfg.Identify(req.Request)
	}
	return Identity{
		IP:        clientIP(forwarded, req.RemoteAddress, z.cfg.TrustProxy),
		UserAgent: req.Headers.Get("User-Agent"),
		UserID:    userID,
	}
}

// ingest stores a row; a closed day is not an error but "day_closed".
func (z *Zaehlwerk) ingest(ctx context.Context, in IngestInput) (stored bool, closed bool, err error) {
	row, err := Ingest(ctx, in, z.ic)
	var dc *DayClosedError
	if errors.As(err, &dc) {
		return false, true, nil
	}
	if err != nil || row == nil {
		return false, false, err
	}
	return true, false, z.store.InsertEvent(ctx, *row)
}

// Record records a finished request as a page view when the views rules
// say it is one (spec "Views"): method, status, content type and prefetch
// first, then the route template, the catch-all rule, routes.exclude and
// bots. The IP address, user agent, user id and raw path are read for
// the hash and never stored.
func (z *Zaehlwerk) Record(ctx context.Context, in RecordInput) (RecordResult, error) {
	if !isView(in, z.r.views, z.cfg.ViewsFunc) {
		return RecordResult{Reason: "not_a_view"}, nil
	}
	if in.Route == "" {
		return RecordResult{Reason: "no_route"}, nil
	}
	route := recordedRoute(in.Route)
	if route == "" {
		return RecordResult{Reason: "catch_all"}, nil
	}
	if isExcluded(route, z.r.exclude) {
		return RecordResult{Reason: "excluded"}, nil
	}
	if isBot(in.Headers.Get("User-Agent")) {
		return RecordResult{Reason: "bot"}, nil
	}
	at := in.At
	if at == 0 {
		at = z.now()
	}
	id := z.identity(Request{Headers: in.Headers, RemoteAddress: in.RemoteAddress, Request: in.Request}, true)
	stored, closed, err := z.ingest(ctx, IngestInput{
		Kind:      "view",
		Route:     route,
		Referrer:  in.Headers.Get("Referer"),
		IP:        id.IP,
		UserAgent: id.UserAgent,
		UserID:    id.UserID,
		At:        at,
	})
	switch {
	case err != nil:
		return RecordResult{}, err
	case closed:
		return RecordResult{Reason: "day_closed"}, nil
	case !stored:
		return RecordResult{Reason: "no_route"}, nil
	}
	return RecordResult{Recorded: true}, nil
}

// Track records a named event. Only the props on the allow-list for that
// name are kept. The person behind it is read from the request in ctx
// (see WithRequest); a name declared in EventsWithoutPerson never reads
// the request, so it has no visitor.
func (z *Zaehlwerk) Track(ctx context.Context, name string, props map[string]any) error {
	in := IngestInput{Kind: "event", Name: name, Props: props, At: z.now()}
	if !z.noPerson[name] {
		req, has := ctx.Value(requestKey{}).(Request)
		id := z.identity(req, has)
		in.IP, in.UserAgent, in.UserID = id.IP, id.UserAgent, id.UserID
	}
	_, _, err := z.ingest(ctx, in)
	return err
}
