package zaehlwerk

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"sync"
	"time"
)

const (
	// LeaseMS is how long a job lease lasts; an expired lease may be taken over.
	LeaseMS = 10 * 60_000
	// OverdueCheckMS is how often per process the overdue check reads the
	// meta table at most.
	OverdueCheckMS = 60_000
	// OverdueAfterMS is how long after its end a day is overdue.
	OverdueAfterMS = 2 * hourMS

	leaseRollup   = "lease/rollup"
	leaseDayClose = "lease/day_close"
	leaseRetent   = "lease/retention"
)

// ErrClosed is returned by calls on an instance after Close.
var ErrClosed = errors.New("zaehlwerk: closed")

// JobResult is one job's result: it ran (Report holds what it did), or
// another process held its lease (Reason "leased"), or it failed (Reason
// "failed"; RunJobs then also returns the error).
type JobResult[R any] struct {
	Ran    bool
	Reason string
	Report R
}

// RunReport is the result of RunJobs.
type RunReport struct {
	Rollup    JobResult[RollupReport]
	DayClose  JobResult[DayCloseReport]
	Retention JobResult[RetentionReport]
}

// JobStatus says when day close last ran and whether it is overdue.
type JobStatus struct {
	// LastDayClose is the last closed day, or nil if none.
	LastDayClose *string
	// DayCloseOverdue is true when a UTC day ended more than two hours ago
	// and has not been closed; before the first day close, only once an
	// event of such a day exists.
	DayCloseOverdue bool
}

// mustBeClosed is the last day that must be closed at now.
func mustBeClosed(now int64) string {
	return UTCDay(floorDiv(now-OverdueAfterMS, dayMS)*dayMS - dayMS)
}

type runnerDeps struct {
	store     *Store
	profile   Profile
	props     map[string][]string
	depth     int
	retention Retention
	app       string
	// auto runs the timer; otherwise jobs only run when called or nudged.
	auto  bool
	warn  func(Warning)
	clock func() int64
	// delay is the wait until the next timer run; tests replace it.
	delay func(now int64) time.Duration
}

// runner runs the jobs under leases, on a timer and when a request finds
// day close overdue.
type runner struct {
	runnerDeps
	ctx    context.Context
	cancel context.CancelFunc

	mu        sync.Mutex
	closed    bool
	running   bool
	again     bool
	checked   bool
	lastCheck int64
	warnedFor string
	wg        sync.WaitGroup // background runs and checks
	timer     sync.WaitGroup // the timer goroutine
}

func defaultDelay(now int64) time.Duration {
	next := (floorDiv(now-rollupGraceMS, hourMS)+1)*hourMS + rollupGraceMS
	d := time.Duration(next-now) * time.Millisecond
	return max(d, time.Second)
}

func newRunner(ctx context.Context, d runnerDeps) *runner {
	if d.delay == nil {
		d.delay = defaultDelay
	}
	ctx, cancel := context.WithCancel(ctx)
	r := &runner{runnerDeps: d, ctx: ctx, cancel: cancel}
	// A cancelled parent context stops the runner like Close.
	go func() {
		<-ctx.Done()
		r.mu.Lock()
		r.closed = true
		r.mu.Unlock()
	}()
	return r
}

func (r *runner) warnSafe(w Warning) {
	defer func() { _ = recover() }() // a failing hook must not break background work
	r.warn(w)
}

func newOwner() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func leased[R any](ctx context.Context, r *runner, name string, now int64, fn func() (R, error)) (JobResult[R], error) {
	owner := newOwner()
	ok, err := r.store.acquireLease(ctx, name, owner, now, now+LeaseMS)
	if err != nil {
		return JobResult[R]{Reason: "failed"}, err
	}
	if !ok {
		return JobResult[R]{Reason: "leased"}, nil
	}
	rep, err := fn()
	// A failed release must not hide the job's result or error; the lease
	// then simply expires.
	_ = r.store.releaseLease(context.WithoutCancel(ctx), name, owner, now)
	if err != nil {
		return JobResult[R]{Reason: "failed"}, err
	}
	return JobResult[R]{Ran: true, Report: rep}, nil
}

// runJobs runs rollup, day close and retention in this order, each under
// its own lease. A job that fails releases its lease and the following
// jobs still run; the error joins every failure.
func (r *runner) runJobs(ctx context.Context, now int64) (RunReport, error) {
	var rep RunReport
	var errs []error
	var err error
	rep.Rollup, err = leased(ctx, r, leaseRollup, now, func() (RollupReport, error) {
		return rollup(ctx, r.store, r.profile, now, "")
	})
	errs = append(errs, err)
	rep.DayClose, err = leased(ctx, r, leaseDayClose, now, func() (DayCloseReport, error) {
		return dayClose(ctx, r.store, dayCloseOptions{profile: r.profile, props: r.props, depth: r.depth}, now)
	})
	errs = append(errs, err)
	rep.Retention, err = leased(ctx, r, leaseRetent, now, func() (RetentionReport, error) {
		return retention(ctx, r.store, r.profile, r.retention, now, "")
	})
	errs = append(errs, err)
	return rep, errors.Join(errs...)
}

func (r *runner) status(ctx context.Context) (JobStatus, error) {
	mark, has, err := r.store.getMeta(ctx, metaDayCloseLast)
	if err != nil {
		return JobStatus{}, err
	}
	due := mustBeClosed(r.clock())
	if has && mark != "" {
		return JobStatus{LastDayClose: &mark, DayCloseOverdue: mark < due}, nil
	}
	// Never closed: overdue only if an event of a day that should be
	// closed by now is waiting (a fresh install is not overdue).
	first, ok, err := r.store.firstEventAtOrAfter(ctx, -(1<<53 - 1), "")
	if err != nil {
		return JobStatus{}, err
	}
	return JobStatus{DayCloseOverdue: ok && first < dayStart(due)+dayMS}, nil
}

// background starts a run unless one is in flight; reports errors as
// warnings.
func (r *runner) background() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	if r.running {
		r.again = true
		r.mu.Unlock()
		return
	}
	r.running = true
	r.wg.Add(1)
	r.mu.Unlock()
	go func() {
		defer r.wg.Done()
		for {
			if _, err := r.runJobs(r.ctx, r.clock()); err != nil && r.ctx.Err() == nil {
				r.warnSafe(Warning{Code: "job_failed", Message: "Zählwerk: a job failed: " + err.Error(), Err: err})
			}
			r.mu.Lock()
			if r.again && !r.closed {
				r.again = false
				r.mu.Unlock()
				continue
			}
			r.running = false
			r.mu.Unlock()
			return
		}
	}()
}

// start catches up in the background and arms the timer (auto only).
func (r *runner) start() {
	if !r.auto {
		return
	}
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.timer.Add(1)
	r.mu.Unlock()
	go func() {
		defer r.timer.Done()
		for {
			t := time.NewTimer(r.delay(r.clock()))
			select {
			case <-r.ctx.Done():
				t.Stop()
				return
			case <-t.C:
				r.background()
			}
		}
	}()
	r.background()
}

// nudge checks, at most once a minute, whether day close is overdue and,
// if so, warns (once per overdue day) and starts the jobs in the
// background. It never fails and never waits.
func (r *runner) nudge() {
	at := r.clock()
	r.mu.Lock()
	if r.closed || (r.checked && at-r.lastCheck < OverdueCheckMS) {
		r.mu.Unlock()
		return
	}
	r.checked, r.lastCheck = true, at
	r.wg.Add(1)
	r.mu.Unlock()
	go func() {
		defer r.wg.Done()
		if err := r.check(at); err != nil && r.ctx.Err() == nil {
			r.warnSafe(Warning{Code: "job_failed", Message: "Zählwerk: the day close check failed: " + err.Error(), Err: err})
		}
	}()
}

func (r *runner) check(at int64) error {
	s, err := r.status(r.ctx)
	if err != nil || !s.DayCloseOverdue {
		return err
	}
	day := mustBeClosed(at)
	r.mu.Lock()
	first := r.warnedFor != day
	r.warnedFor = day
	r.mu.Unlock()
	if first {
		last := "none"
		if s.LastDayClose != nil {
			last = *s.LastDayClose
		}
		r.warnSafe(Warning{
			Code:         "day_close_overdue",
			Message:      fmt.Sprintf("Zählwerk: day close is overdue; the last closed day is %s. Starting the jobs.", last),
			LastDayClose: s.LastDayClose,
		})
	}
	r.background()
	return nil
}

// idle waits until no background work is in flight.
func (r *runner) idle() { r.wg.Wait() }

// close stops the timer and waits for background work; later starts and
// nudges do nothing.
func (r *runner) close() {
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
	r.cancel()
	r.timer.Wait()
	r.wg.Wait()
}
