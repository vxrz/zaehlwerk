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
	runner   *runner

	warnOnce sync.Once

	handlerOnce sync.Once
	handler     *httpHandler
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
	depth := 1
	if cfg.ModulesDepth != nil {
		depth = *cfg.ModulesDepth
	}
	z.runner = newRunner(ctx, runnerDeps{
		store: store, profile: r.profile, props: r.props, depth: depth, retention: cfg.Retention,
		app: r.app, auto: r.jobs == "auto", warn: z.warn, clock: now,
	})
	z.runner.start()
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
	if err := z.begin(); err != nil {
		return RecordResult{}, err
	}
	if !isView(in, z.r.views, z.cfg.ViewsFunc) {
		return RecordResult{Reason: "not_a_view"}, nil
	}
	at := in.At
	if at == 0 {
		at = z.now()
	}
	return z.view(ctx, in.Route, Request{Headers: in.Headers, RemoteAddress: in.RemoteAddress, Request: in.Request},
		in.Headers.Get("Referer"), at)
}

// view is the part of Record after the method and status checks, which the
// collector shares: the route template, the catch-all rule, routes.exclude,
// bots, then the hash and the row.
func (z *Zaehlwerk) view(ctx context.Context, template string, req Request, referrer string, at int64) (RecordResult, error) {
	if template == "" {
		return RecordResult{Reason: "no_route"}, nil
	}
	route := recordedRoute(template)
	if route == "" {
		return RecordResult{Reason: "catch_all"}, nil
	}
	if isExcluded(route, z.r.exclude) {
		return RecordResult{Reason: "excluded"}, nil
	}
	if isBot(req.Headers.Get("User-Agent")) {
		return RecordResult{Reason: "bot"}, nil
	}
	id := z.identity(req, true)
	stored, closed, err := z.ingest(ctx, IngestInput{
		Kind:      "view",
		Route:     route,
		Referrer:  referrer,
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
	if err := z.begin(); err != nil {
		return err
	}
	in := IngestInput{Kind: "event", Name: name, Props: props, At: z.now()}
	if !z.noPerson[name] {
		req, has := ctx.Value(requestKey{}).(Request)
		id := z.identity(req, has)
		in.IP, in.UserAgent, in.UserID = id.IP, id.UserAgent, id.UserID
	}
	_, _, err := z.ingest(ctx, in)
	return err
}

// begin refuses calls after Close and runs the overdue check (spec "Day
// close must run") without delaying the caller.
func (z *Zaehlwerk) begin() error {
	if err := z.closedErr(); err != nil {
		return err
	}
	z.runner.nudge()
	return nil
}

// RunJobs runs rollup, day close and retention in this order, each under
// its own lease, so two processes never run the same job at once; a job
// whose lease another process holds reports Reason "leased". A job that
// fails releases its lease, the following jobs still run, and the error
// joins every failure. With Jobs "manual" the host calls this at least
// once a day.
func (z *Zaehlwerk) RunJobs(ctx context.Context) (RunReport, error) {
	if err := z.closedErr(); err != nil {
		return RunReport{}, err
	}
	return z.runner.runJobs(ctx, z.now())
}

func (z *Zaehlwerk) closedErr() error {
	z.runner.mu.Lock()
	defer z.runner.mu.Unlock()
	if z.runner.closed {
		return ErrClosed
	}
	return nil
}

// Status says when day close last ran and whether it is overdue.
func (z *Zaehlwerk) Status(ctx context.Context) (JobStatus, error) {
	return z.runner.status(ctx)
}

// Close stops the scheduler and waits for background work. The host's
// database stays open. Record, Track and RunJobs return ErrClosed after it.
// Cancelling the context given to New does the same, without waiting.
func (z *Zaehlwerk) Close() error {
	z.runner.close()
	return nil
}
