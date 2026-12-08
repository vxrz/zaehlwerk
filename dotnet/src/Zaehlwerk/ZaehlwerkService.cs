using System.Globalization;
using Zaehlwerk.Internal;
using Zaehlwerk.Internal.Http;
using Zaehlwerk.Internal.Query;

namespace Zaehlwerk;

/// <summary>Why a request was not recorded as a view.</summary>
public enum RecordSkip
{
    /// <summary>It is not a page view under the <c>views</c> setting.</summary>
    NotAView,

    /// <summary>No route matched, so there is no template to record.</summary>
    NoRoute,

    /// <summary>The route is only a catch-all.</summary>
    CatchAll,

    /// <summary>The route is on <c>routes.exclude</c>.</summary>
    Excluded,

    /// <summary>The user agent is a known bot.</summary>
    Bot,

    /// <summary>The day is closed: its salt is gone.</summary>
    DayClosed,
}

/// <summary>The outcome of <see cref="ZaehlwerkService.RecordAsync"/>.</summary>
/// <param name="Recorded">Whether a view was stored.</param>
/// <param name="Reason">Why not, when <paramref name="Recorded"/> is false.</param>
public sealed record RecordResult(bool Recorded, RecordSkip? Reason = null);

/// <summary>
/// The request behind a view or an event. The SDK reads the client address,
/// the user agent and the user id from it to make the daily visitor hash and
/// the device class, and stores none of them.
/// </summary>
public record RequestContext
{
    /// <summary>
    /// The request headers; names are matched without regard to case. A header
    /// sent on several lines appears once per line (a dictionary does, too, if
    /// the host joined them), and the lines are joined with ", ".
    /// </summary>
    public IEnumerable<KeyValuePair<string, string>>? Headers { get; init; }

    /// <summary>The address of the connection, as the server saw it.</summary>
    public string? RemoteAddress { get; init; }

    /// <summary>The host's own request object, passed to <see cref="ZaehlwerkOptions.Identify"/>.</summary>
    public object? Request { get; init; }
}

/// <summary>A finished server request, as an adapter passes it to <see cref="ZaehlwerkService.RecordAsync"/>.</summary>
public sealed record RecordRequest : RequestContext
{
    /// <summary>The HTTP method.</summary>
    public required string Method { get; init; }

    /// <summary>The matched route template with <c>:name</c> parameters, or null if none matched.</summary>
    public string? Route { get; init; }

    /// <summary>The response status.</summary>
    public required int Status { get; init; }

    /// <summary>The response's <c>Content-Type</c>.</summary>
    public string? ContentType { get; init; }

    /// <summary>Milliseconds since the epoch; the clock if not set.</summary>
    public long? At { get; init; }
}

/// <summary>
/// Records page views and custom events into the host's database. It
/// validates the configuration (throwing <see cref="ZaehlwerkConfigException"/>
/// naming the setting), then runs the migrations in the background;
/// <see cref="Ready"/> completes when they are done. With <c>Jobs</c> on auto it
/// then runs the jobs on an hourly timer; <see cref="RunJobsAsync"/> runs them on
/// demand. <see cref="AskAsync"/> answers questions through the query layer.
/// </summary>
public sealed class ZaehlwerkService : IAsyncDisposable
{
    private readonly ResolvedConfig _cfg;
    private readonly Func<RecordInput, bool>? _viewsRule;
    private readonly Func<object?, string?>? _identify;
    private readonly TrustProxyOptions? _trustProxy;
    private readonly Action<ZaehlwerkWarning>? _onWarning;
    private readonly Func<long> _now;
    private readonly SqlExecutor _sql;
    private readonly Store _store;
    private readonly IngestContext _ingest;
    private readonly JobRunner _runner;
    private readonly QueryEngine _query;
    private readonly HttpApi _http;
    private readonly string _rejectedKey;
    private readonly HashSet<string> _withoutPerson;
    private readonly AsyncLocal<RequestContext?> _current = new();
    private int _warnedForwarded;
    private readonly object _gate = new();
    private readonly TaskCompletionSource _idle = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _inFlight;
    private volatile bool _closed;

    private ZaehlwerkService(ZaehlwerkOptions options)
    {
        _cfg = ConfigResolver.Resolve(options);
        var database = options.Database ?? throw new ZaehlwerkConfigException("database", "must be given: the connection events are stored in");
        var dialect = database.Dialect ?? InferDialect(database);
        _viewsRule = options.ViewsRule;
        _identify = options.Identify;
        _trustProxy = options.TrustProxy;
        _onWarning = options.OnWarning;
        _now = Clock(options.Now);
        _withoutPerson = [.. _cfg.EventsWithoutPerson];
        _sql = new SqlExecutor(database.Connection, dialect);
        _store = new Store(_sql, options.TablePrefix, _now);
        var country = options.Country;
        _ingest = new IngestContext(
            _cfg.Profile,
            _cfg.App,
            _cfg.Props,
            _store,
            country is null ? null : ip => country(ip));
        _runner = new JobRunner(new JobRunnerOptions(
            _store.Jobs,
            _cfg.Profile,
            [.. _cfg.Props.Values.SelectMany(keys => keys)],
            _cfg.ModuleDepth,
            _cfg.Retention,
            _cfg.Jobs == "auto",
            Warn,
            _now));
        _query = new QueryEngine(new QueryConfig(
            _cfg.ProfileId,
            _cfg.Profile,
            _cfg.App,
            _store,
            _cfg.K,
            _cfg.Props.Values.SelectMany(keys => keys).ToHashSet(StringComparer.Ordinal),
            _cfg.EventsWithoutPerson,
            _cfg.Country,
            _cfg.ModuleDepth,
            _cfg.AccessLog,
            options.OnAccess,
            _now));
        _rejectedKey = $"collector_rejected/{_cfg.App}";
        var collector = _cfg.Collector is { } collectorOptions
            ? new Collector(new CollectorDeps(
                collectorOptions,
                _trustProxy is not null,
                // The page's own Referer header is the raw URL of the page: only the
                // beacon's referrer field (the external referrer) is used.
                (route, referrer, request, ctx, ct) => ViewAsync(
                    route,
                    new RequestContext
                    {
                        Headers = HttpText.MergeHeaders(request.Headers),
                        RemoteAddress = ctx.RemoteAddress,
                        Request = ctx.Request ?? request,
                    },
                    referrer,
                    _now(),
                    ct),
                (_, ct) => _store.Jobs.BumpMetaAsync(_rejectedKey, 1, _now(), ct),
                (request, ctx) => RequestRules.ClientIp(request.Header("x-forwarded-for"), ctx.RemoteAddress, _trustProxy) ?? string.Empty,
                error => Warn(new ZaehlwerkWarning(
                    "record_failed",
                    $"Zählwerk: a beacon could not be recorded: {error.Message}")
                { Error = error }),
                _now))
            : null;
        _http = new HttpApi(new HttpDeps(
            _cfg,
            _query,
            _store,
            _runner.StatusAsync,
            async () =>
            {
                if (_closed)
                {
                    throw new InvalidOperationException("zaehlwerk: closed");
                }
                await BeginAsync().ConfigureAwait(false);
            },
            () => _closed,
            collector,
            RejectedAsync,
            _now,
            options.Authorize,
            options.Identify));
        Ready = Task.Run(async () =>
        {
            await _store.MigrateAsync().ConfigureAwait(false);
            _runner.Start();
        });
        // Callers see the error through Ready and every other call; an
        // unawaited Ready must not crash the host.
        Ready.ContinueWith(static _ => { }, TaskContinuationOptions.OnlyOnFaulted);
    }

    /// <summary>Completes once the migrations ran.</summary>
    public Task Ready { get; }

    /// <summary>
    /// The path the HTTP API, the collector and the dashboard are served under, as
    /// configured (<c>/zw</c> by default, <c>/</c> or a path without a trailing slash).
    /// An adapter passes requests at or below it to <see cref="HandleAsync"/>.
    /// </summary>
    public string BasePath => _cfg.BasePath;

    /// <summary>
    /// Sets Zählwerk up. Throws <see cref="ZaehlwerkConfigException"/> for a
    /// setting that is wrong or that the profile forbids.
    /// </summary>
    public static ZaehlwerkService Create(ZaehlwerkOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return new ZaehlwerkService(options);
    }

    /// <summary>The one entry for server views; an adapter calls it for each finished request.</summary>
    public async Task<RecordResult> RecordAsync(RecordRequest input, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(input);
        Enter();
        try
        {
            return await RecordCoreAsync(input, ct).ConfigureAwait(false);
        }
        finally
        {
            Exit();
        }
    }

    private async Task<RecordResult> RecordCoreAsync(RecordRequest input, CancellationToken ct)
    {
        await BeginAsync().ConfigureAwait(false);
        if (!RequestRules.IsView(input, _cfg.Views, _viewsRule))
        {
            return new RecordResult(false, RecordSkip.NotAView);
        }
        if (string.IsNullOrEmpty(input.Route))
        {
            return new RecordResult(false, RecordSkip.NoRoute);
        }
        var route = RequestRules.RecordedRoute(input.Route);
        if (route is null)
        {
            return new RecordResult(false, RecordSkip.CatchAll);
        }
        if (RequestRules.IsExcluded(route, _cfg.Exclude))
        {
            return new RecordResult(false, RecordSkip.Excluded);
        }
        return await ViewAsync(route, input, input.Headers is null ? null : RequestRules.Header(input.Headers, "referer"), input.At ?? _now(), ct).ConfigureAwait(false);
    }

    /// <summary>The rules after the view rules: bot, identity, ingestion. The collector comes in here, as it has no response to read.</summary>
    private async Task<RecordResult> ViewAsync(string route, RequestContext ctx, string? referrer, long at, CancellationToken ct)
    {
        if (RequestRules.IsBot(RequestRules.Header(ctx.Headers, "user-agent")))
        {
            return new RecordResult(false, RecordSkip.Bot);
        }
        var who = Identity(ctx);
        var row = await TryIngestAsync(
            new IngestInput
            {
                IsView = true,
                Route = route,
                Referrer = referrer,
                Ip = who.Ip,
                UserAgent = who.UserAgent,
                UserId = who.UserId,
                At = at,
            },
            ct).ConfigureAwait(false);
        if (row is DayClosedMarker)
        {
            return new RecordResult(false, RecordSkip.DayClosed);
        }
        return row is Stored ? new RecordResult(true) : new RecordResult(false, RecordSkip.NoRoute);
    }

    /// <summary>
    /// A custom event. Props are filtered by the <c>props</c> allow-list. The
    /// request behind it is <paramref name="request"/> or the one of
    /// <see cref="WithRequest"/>; an event declared in <c>eventsWithoutPerson</c>
    /// reads no request at all.
    /// </summary>
    public async Task TrackAsync(string name, IReadOnlyDictionary<string, object?>? props = null, RequestContext? request = null, CancellationToken ct = default)
    {
        Enter();
        try
        {
            await TrackCoreAsync(name, props, request, ct).ConfigureAwait(false);
        }
        finally
        {
            Exit();
        }
    }

    private async Task TrackCoreAsync(string name, IReadOnlyDictionary<string, object?>? props, RequestContext? request, CancellationToken ct)
    {
        await BeginAsync().ConfigureAwait(false);
        var who = _withoutPerson.Contains(name) ? default : Identity(request ?? _current.Value);
        await TryIngestAsync(
            new IngestInput
            {
                IsView = false,
                Name = name,
                Props = props,
                Ip = who.Ip,
                UserAgent = who.UserAgent,
                UserId = who.UserId,
                At = _now(),
            },
            ct).ConfigureAwait(false);
    }

    /// <summary>
    /// Runs rollup, day close and retention in this order, each under its own
    /// lease in <c>meta</c>. A job whose lease another process holds is reported
    /// as not run. A job that throws releases its lease and the following jobs
    /// still run; the first error is then thrown. For <c>Jobs = Manual</c> hosts:
    /// call it at least once a day, from a timer or a scheduled function.
    /// </summary>
    /// <param name="now">Milliseconds since the epoch; the clock if not set.</param>
    /// <param name="ct">Cancels the jobs between statements.</param>
    public async Task<RunReport> RunJobsAsync(long? now = null, CancellationToken ct = default)
    {
        Enter();
        try
        {
            await Ready.ConfigureAwait(false);
            return await _runner.RunJobsAsync(now, ct).ConfigureAwait(false);
        }
        finally
        {
            Exit();
        }
    }

    /// <summary>When day close last ran, and whether it is overdue: a UTC day ended more than two hours ago and is not closed.</summary>
    public async Task<JobStatus> StatusAsync(CancellationToken ct = default)
    {
        Enter();
        try
        {
            await Ready.ConfigureAwait(false);
            return await _runner.StatusAsync(ct).ConfigureAwait(false);
        }
        finally
        {
            Exit();
        }
    }

    /// <summary>
    /// Answers a question for <paramref name="actor"/> from the rollups, with
    /// k-anonymity and complementary suppression as the profile says. Every
    /// question, a refused one too, is written to the access log (its shape, never
    /// its answer) and handed to <see cref="ZaehlwerkOptions.OnAccess"/> before it
    /// is answered; if either fails, the error is thrown and nothing is answered.
    /// A question the format or the profile does not allow returns a <see cref="Refusal"/>.
    /// There is no cap on the period here; <see cref="ZaehlwerkOptions.MaxPeriodDays"/>
    /// belongs to the HTTP API (<see cref="HandleAsync"/>).
    /// </summary>
    /// <param name="actor">Who asks, as the access log records it; not empty.</param>
    /// <param name="question">The question.</param>
    /// <param name="ct">Cancels the reads.</param>
    public Task<AskResult> AskAsync(string actor, Question question, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(question);
        return AskTreeAsync(actor, question.ToTree(), ct);
    }

    /// <summary>A question as a JSON tree, as HTTP and the conformance scenarios pass it; checked as untyped JSON.</summary>
    internal async Task<AskResult> AskTreeAsync(string actor, object? question, CancellationToken ct = default)
    {
        Enter();
        try
        {
            await BeginAsync().ConfigureAwait(false);
            return await _query.AskAsync(actor, question, ct).ConfigureAwait(false);
        }
        finally
        {
            Exit();
        }
    }

    /// <summary>Records a read of the access log itself, as a question is recorded.</summary>
    internal async Task LogReadAsync(string actor, object? shape, string outcome = "answered", CancellationToken ct = default)
    {
        Enter();
        try
        {
            await BeginAsync().ConfigureAwait(false);
            await _query.LogReadAsync(actor, shape, outcome, ct).ConfigureAwait(false);
        }
        finally
        {
            Exit();
        }
    }

    /// <summary>
    /// Answers one HTTP request with no framework behind it: the API under <c>BasePath</c>
    /// (<c>/api/v1/meta</c>, <c>/stats</c>, <c>/access-log</c>), the collector (<c>POST /collect</c>)
    /// and the dashboard's files (spec "Query layer and API", "Collector", "Dashboard"). An adapter
    /// turns the server's request into an <see cref="HttpRequest"/> and writes the answer back. A failure
    /// of the request is a 500 and a disposed service answers 503; only a cancelled
    /// <paramref name="ct"/> throws. Every use of the database goes through the service's one
    /// statement at a time, like recording does.
    /// </summary>
    /// <param name="request">The request; the path as sent, matched exactly.</param>
    /// <param name="context">The framework's request, the actor and the connection's address.</param>
    /// <param name="ct">Cancels the reads of the body and of the database.</param>
    public async Task<HttpResponse> HandleAsync(HttpRequest request, HandlerContext? context = null, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        // A disposed service still answers, with 404, 405 or 503, and touches no database.
        var entered = TryEnter();
        try
        {
            return await _http.HandleAsync(request, context ?? new HandlerContext(), ct).ConfigureAwait(false);
        }
        finally
        {
            if (entered)
            {
                Exit();
            }
        }
    }

    /// <summary>The number of beacons the collector dropped (<c>collector_rejected</c> in meta).</summary>
    private async Task<double> RejectedAsync(CancellationToken ct)
    {
        var raw = await _store.Jobs.GetMetaAsync(_rejectedKey, ct).ConfigureAwait(false);
        var n = raw is null ? 0 : Js.ToNumber(raw);
        return double.IsFinite(n) ? n : 0;
    }

    /// <summary>The query layer, for the HTTP handler: its k and the dimensions a question may use.</summary>
    internal QueryEngine Query => _query;

    /// <summary>Completes when no background job run or overdue check is in flight; for tests.</summary>
    internal Task IdleAsync() => _runner.IdleAsync();

    /// <summary>The check every view and event makes: at most once a minute it looks for an overdue day close and starts the jobs.</summary>
    private async Task BeginAsync()
    {
        await Ready.ConfigureAwait(false);
        _runner.Nudge();
    }

    /// <summary>
    /// Makes <paramref name="request"/> the current request for
    /// <see cref="TrackAsync"/> calls in this asynchronous flow, until the
    /// returned value is disposed.
    /// </summary>
    public IDisposable WithRequest(RequestContext request)
    {
        var previous = _current.Value;
        _current.Value = request;
        return new Restore(() => _current.Value = previous);
    }

    /// <summary>Stops accepting events, waits for the calls already running, and leaves the host's connection open.</summary>
    public async ValueTask DisposeAsync()
    {
        lock (_gate)
        {
            _closed = true;
            if (_inFlight == 0)
            {
                _idle.TrySetResult();
            }
        }
        // Calls already running finish first; new ones are refused.
        await _idle.Task.ConfigureAwait(false);
        try
        {
            await Ready.ConfigureAwait(false);
        }
        catch (Exception)
        {
            // The caller saw the error through Ready.
        }
        // The timer and the jobs it started end before the connection lock goes.
        await _runner.CloseAsync().ConfigureAwait(false);
        _runner.Dispose();
        _sql.Dispose();
    }

    private sealed class Restore(Action restore) : IDisposable
    {
        public void Dispose() => restore();
    }

    private sealed record Stored;

    private sealed record DayClosedMarker;

    private void Enter()
    {
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_closed, this);
            _inFlight++;
        }
    }

    private bool TryEnter()
    {
        lock (_gate)
        {
            if (_closed)
            {
                return false;
            }
            _inFlight++;
            return true;
        }
    }

    private void Exit()
    {
        lock (_gate)
        {
            if (--_inFlight == 0 && _closed)
            {
                _idle.TrySetResult();
            }
        }
    }

    /// <summary>Ingests and stores the row; reports a closed day instead of throwing.</summary>
    private async Task<object?> TryIngestAsync(IngestInput input, CancellationToken ct)
    {
        EventRow? row;
        try
        {
            row = await Ingestor.RunAsync(input, _ingest, ct).ConfigureAwait(false);
        }
        catch (DayClosedException)
        {
            return new DayClosedMarker();
        }
        if (row is null)
        {
            return null;
        }
        await _store.InsertEventAsync(row, ct).ConfigureAwait(false);
        return new Stored();
    }

    private (string? Ip, string? UserAgent, string? UserId) Identity(RequestContext? ctx)
    {
        if (ctx is null)
        {
            return default;
        }
        var forwarded = RequestRules.Header(ctx.Headers, "x-forwarded-for");
        if (forwarded is not null && _trustProxy is null && Interlocked.Exchange(ref _warnedForwarded, 1) == 0)
        {
            Warn(new ZaehlwerkWarning(
                "forwarded_for_ignored",
                "Zählwerk: an X-Forwarded-For header arrived but trustProxy is off; every client behind the proxy counts as the proxy. Set trustProxy to the number of proxy hops or their addresses."));
        }
        var userId = _identify is not null && _cfg.Profile.Visitor.Identity.Contains(IdentitySource.UserId)
            ? _identify(ctx.Request)
            : null;
        return (
            RequestRules.ClientIp(forwarded, ctx.RemoteAddress, _trustProxy),
            RequestRules.Header(ctx.Headers, "user-agent"),
            userId);
    }

    internal void Warn(ZaehlwerkWarning warning)
    {
        try
        {
            if (_onWarning is null)
            {
                Console.Error.WriteLine(warning.Message);
            }
            else
            {
                _onWarning(warning);
            }
        }
        catch (Exception)
        {
            // A failing warning hook must not stop ingestion.
        }
    }

    private static SqlDialect InferDialect(DatabaseOptions database)
    {
        var type = database.Connection.GetType().FullName ?? string.Empty;
        if (type.Contains("Npgsql", StringComparison.Ordinal))
        {
            return SqlDialect.Postgres;
        }
        if (type.Contains("Sqlite", StringComparison.Ordinal))
        {
            return SqlDialect.Sqlite;
        }
        throw new ZaehlwerkConfigException("database", $"the dialect of {type} is not known; set Dialect to Sqlite or Postgres");
    }

    /// <summary>The host's clock, checked on every read, or the system clock.</summary>
    private static Func<long> Clock(Func<long>? host)
    {
        if (host is null)
        {
            return () => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        }
        return () =>
        {
            var t = host();
            return t < 0 ? throw new InvalidOperationException("zaehlwerk: Now must return integer milliseconds UTC, not negative") : t;
        };
    }
}
