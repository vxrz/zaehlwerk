using System.Runtime.ExceptionServices;

namespace Zaehlwerk.Internal;

/// <summary>What the runner needs from the service.</summary>
internal sealed record JobRunnerOptions(
    JobStore Jobs,
    Profile Profile,
    IReadOnlyCollection<string> PropKeys,
    int ModuleDepth,
    RetentionOptions Retention,
    bool Scheduled,
    Action<ZaehlwerkWarning> Warn,
    Func<long> Now);

/// <summary>
/// Runs rollup, day close and retention under leases, runs them on an hourly
/// timer, and checks whether day close is overdue (port of <c>jobs/runner.ts</c>).
/// </summary>
internal sealed class JobRunner(JobRunnerOptions options) : IDisposable
{
    /// <summary>How long a job lease lasts; an expired lease may be taken over.</summary>
    public const long LeaseMs = 10 * 60_000;

    /// <summary><see cref="Nudge"/> reads the meta table at most this often.</summary>
    public const long OverdueCheckMs = 60_000;

    /// <summary>Day close is overdue when its day ended longer ago than this.</summary>
    public const long OverdueAfterMs = 2 * JobKeys.HourMs;

    public const string LeaseRollup = "lease/rollup";
    public const string LeaseDayClose = "lease/day_close";
    public const string LeaseRetention = "lease/retention";

    private readonly object _lock = new();
    private readonly HashSet<Task> _work = [];
    private readonly CancellationTokenSource _stop = new();
    private Task? _running;
    private Task? _scheduler;
    private bool _again;
    private bool _closed;
    private bool _disposed;
    private long? _lastCheck;
    private string? _warnedFor;

    /// <summary>The last day that must be closed at <paramref name="now"/>, as <c>YYYY-MM-DD</c>.</summary>
    public static string MustBeClosed(long now) =>
        JobStore.ToDay((JobKeys.FloorDiv(now - OverdueAfterMs, JobKeys.DayMs) * JobKeys.DayMs) - JobKeys.DayMs);

    /// <summary>
    /// Runs rollup, day close and retention in this order, each under its own
    /// lease. A job that throws releases its lease and the following jobs
    /// still run; the first error is then thrown.
    /// </summary>
    public async Task<RunReport> RunJobsAsync(long? at = null, CancellationToken ct = default, CancellationToken stop = default)
    {
        var now = at ?? options.Now();
        var errors = new List<Exception>();
        var rollup = await SettleAsync(Leased(LeaseRollup, now, c => RollupJob.RunAsync(options.Jobs, options.Profile, now, null, c, stop), ct), errors).ConfigureAwait(false);
        var dayClose = await SettleAsync(Leased(LeaseDayClose, now, c => DayCloseJob.RunAsync(options.Jobs, options.Profile, now, options.PropKeys, options.ModuleDepth, c, stop), ct), errors).ConfigureAwait(false);
        var retention = await SettleAsync(Leased(LeaseRetention, now, c => RetentionJob.RunAsync(options.Jobs, options.Profile, now, options.Retention, null, c), ct), errors).ConfigureAwait(false);
        if (errors.Count > 0)
        {
            ExceptionDispatchInfo.Capture(errors[0]).Throw();
        }
        return new RunReport(rollup, dayClose, retention);
    }

    private async Task<JobResult<R>> Leased<R>(string name, long now, Func<CancellationToken, Task<R>> job, CancellationToken ct)
        where R : class
    {
        var owner = Guid.NewGuid().ToString();
        if (!await options.Jobs.AcquireLeaseAsync(name, owner, now, now + LeaseMs, ct).ConfigureAwait(false))
        {
            return new JobResult<R>(false);
        }
        try
        {
            return new JobResult<R>(true, await job(ct).ConfigureAwait(false));
        }
        finally
        {
            try
            {
                await options.Jobs.ReleaseLeaseAsync(name, owner, now, CancellationToken.None).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // A failed release must not hide the job's result or error; the
                // lease then simply expires.
            }
        }
    }

    private static async Task<JobResult<R>> SettleAsync<R>(Task<JobResult<R>> job, List<Exception> errors)
        where R : class
    {
        try
        {
            return await job.ConfigureAwait(false);
        }
        catch (Exception e)
        {
            errors.Add(e);
            return new JobResult<R>(false);
        }
    }

    public async Task<JobStatus> StatusAsync(CancellationToken ct = default)
    {
        var mark = await options.Jobs.GetMetaAsync(JobKeys.MetaDayCloseLast, ct).ConfigureAwait(false);
        var last = string.IsNullOrEmpty(mark) ? null : mark;
        var due = MustBeClosed(options.Now());
        if (last is not null)
        {
            return new JobStatus(last, string.CompareOrdinal(last, due) < 0);
        }
        // Never closed: overdue only if an event of a day that should be
        // closed by now is waiting (a fresh install is not overdue).
        var first = await options.Jobs.FirstEventAtOrAfterAsync(JobsTime.MinSafe, null, ct).ConfigureAwait(false);
        return new JobStatus(null, first is { } ts && ts < JobStore.DayEnd(due));
    }

    /// <summary>
    /// For ingestion: at most once a minute, checks whether day close is overdue
    /// and, if so, warns (once per overdue day) and starts the jobs in the
    /// background. Never throws, never waits.
    /// </summary>
    public void Nudge()
    {
        long at;
        lock (_lock)
        {
            if (_closed)
            {
                return;
            }
            at = options.Now();
            if (_lastCheck is { } last && at - last < OverdueCheckMs)
            {
                return;
            }
            _lastCheck = at;
            Track(Task.Run(() => CheckAsync(at)));
        }
    }

    private async Task CheckAsync(long at)
    {
        try
        {
            var s = await StatusAsync().ConfigureAwait(false);
            if (!s.DayCloseOverdue)
            {
                return;
            }
            var day = MustBeClosed(at);
            var warn = false;
            lock (_lock)
            {
                if (_warnedFor != day)
                {
                    _warnedFor = day;
                    warn = true;
                }
            }
            if (warn)
            {
                options.Warn(new ZaehlwerkWarning(
                    "day_close_overdue",
                    $"Zählwerk: day close is overdue; the last closed day is {s.LastDayClose ?? "none"}. Starting the jobs.")
                {
                    LastDayClose = s.LastDayClose,
                });
            }
            Background();
        }
        catch (Exception e)
        {
            options.Warn(new ZaehlwerkWarning("job_failed", $"Zählwerk: the day close check failed: {e.Message}") { Error = e });
        }
    }

    /// <summary>Catches up in the background and starts the hourly timer. Does nothing unless the jobs are scheduled.</summary>
    public void Start()
    {
        lock (_lock)
        {
            if (_closed || !options.Scheduled || _scheduler is not null)
            {
                return;
            }
            _scheduler = Task.Run(() => SchedulerAsync(_stop.Token));
        }
        Background();
    }

    /// <summary>Waits until a little after the next full hour, then runs the jobs every hour.</summary>
    private async Task SchedulerAsync(CancellationToken ct)
    {
        try
        {
            var t = options.Now();
            var next = ((JobKeys.FloorDiv(t - JobKeys.RollupGraceMs, JobKeys.HourMs) + 1) * JobKeys.HourMs) + JobKeys.RollupGraceMs;
            await Task.Delay(TimeSpan.FromMilliseconds(Math.Max(next - t, 1_000)), ct).ConfigureAwait(false);
            using var timer = new PeriodicTimer(TimeSpan.FromHours(1));
            do
            {
                Background();
            }
            while (await timer.WaitForNextTickAsync(ct).ConfigureAwait(false));
        }
        catch (OperationCanceledException)
        {
            // Closed.
        }
    }

    /// <summary>Starts the jobs unless a run is in flight (then one more follows it); reports errors as warnings.</summary>
    private void Background()
    {
        lock (_lock)
        {
            if (_closed)
            {
                return;
            }
            if (_running is not null)
            {
                _again = true;
                return;
            }
            // The task takes the lock first thing when it ends, so it cannot
            // finish before `_running` is set.
            var run = Task.Run(RunInBackgroundAsync);
            _running = run;
            Track(run);
        }
    }

    private async Task RunInBackgroundAsync()
    {
        try
        {
            await RunJobsAsync(null, default, _stop.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (_stop.IsCancellationRequested)
        {
            // Closed: the run stopped between days; the next run continues.
        }
        catch (Exception e)
        {
            options.Warn(new ZaehlwerkWarning("job_failed", $"Zählwerk: a job failed: {e.Message}") { Error = e });
        }
        bool again;
        lock (_lock)
        {
            _running = null;
            again = _again && !_closed;
            _again = false;
        }
        if (again)
        {
            Background();
        }
    }

    private void Track(Task task)
    {
        _work.Add(task);
        _ = task.ContinueWith(
            t =>
            {
                lock (_lock)
                {
                    _work.Remove(t);
                }
            },
            CancellationToken.None,
            TaskContinuationOptions.ExecuteSynchronously,
            TaskScheduler.Default);
    }

    /// <summary>Completes when no background work is in flight.</summary>
    public async Task IdleAsync()
    {
        while (true)
        {
            Task[] pending;
            lock (_lock)
            {
                pending = [.. _work];
            }
            if (pending.Length == 0)
            {
                return;
            }
            await Task.WhenAll(pending).ConfigureAwait(false);
        }
    }

    /// <summary>Stops the timer and waits for background work; calling it again does nothing; later <see cref="Start"/> and <see cref="Nudge"/> do nothing.</summary>
    public async Task CloseAsync()
    {
        Task? scheduler;
        lock (_lock)
        {
            if (_disposed)
            {
                return;
            }
            _closed = true;
            scheduler = _scheduler;
        }
        await _stop.CancelAsync().ConfigureAwait(false);
        if (scheduler is not null)
        {
            await scheduler.ConfigureAwait(false);
        }
        await IdleAsync().ConfigureAwait(false);
    }

    /// <summary>Releases the timer's cancellation source; call after <see cref="CloseAsync"/>.</summary>
    public void Dispose()
    {
        lock (_lock)
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
        }
        _stop.Dispose();
    }
}
