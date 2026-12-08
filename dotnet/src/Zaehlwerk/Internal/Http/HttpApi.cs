using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Zaehlwerk.Internal.Query;

namespace Zaehlwerk.Internal.Http;

/// <summary>What the handler needs from the core.</summary>
internal sealed record HttpDeps(
    ResolvedConfig Cfg,
    QueryEngine Query,
    Store Store,
    Func<CancellationToken, Task<JobStatus>> Status,
    Func<Task> Begin,
    Func<bool> IsClosed,
    Collector? Collect,
    Func<CancellationToken, Task<double>> Rejected,
    Func<long> Now,
    Func<object?, ZaehlwerkAction, ValueTask<bool>>? Authorize,
    Func<object?, string?>? Identify);

/// <summary>
/// The framework-neutral handler for the HTTP API (spec "Query layer and API"):
/// <c>meta</c>, <c>stats</c> and <c>access-log</c>, with the collector and the
/// dashboard's files. A port of the TypeScript <c>createHandler</c>. A path is
/// matched exactly as sent, so <c>//</c>, a trailing slash, <c>..</c> and <c>%2F</c>
/// reach no endpoint and no file.
/// </summary>
internal sealed partial class HttpApi
{
    private const int DefaultLimit = 100;
    private const int MaxLimit = 1000;
    private const long MaxSafeInteger = 9_007_199_254_740_991;

    private static readonly string[] Endpoints = ["meta", "stats", "access-log"];
    private static readonly string[] StatsParams = ["metrics", "dimension", "granularity", "period", "from", "to"];
    private static readonly string[] CsvColumns = ["at", "actor", "action", "outcome", "question"];
    private static readonly string[] Outcomes = ["answered", "not_allowed_by_profile", "invalid_question"];

    // What `key in {}` finds on a JavaScript object: filter.<name> for these is "given more than once".
    private static readonly string[] ObjectPrototype =
    [
        "__proto__", "constructor", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString",
        "toString", "valueOf", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
    ];

    /// <summary>A malformed request: answered with 400 <c>invalid_question</c>.</summary>
    private sealed class BadRequest(string message) : Exception(message);

    private readonly HttpDeps _deps;
    private readonly ResolvedConfig _cfg;
    private readonly string _prefix;
    private readonly Dictionary<string, string> _paths;
    private readonly DashboardFiles _dashboard;

    public HttpApi(HttpDeps deps)
    {
        _deps = deps;
        _cfg = deps.Cfg;
        _prefix = _cfg.BasePath == "/" ? string.Empty : _cfg.BasePath;
        _paths = Endpoints.ToDictionary(e => $"{_prefix}/api/v1/{e}", e => e, StringComparer.Ordinal);
        _dashboard = new DashboardFiles(_cfg.BasePath, _cfg.Dashboard);
    }

    private static HttpResponse Forbidden() => Json.Make(new JObject { ["error"] = "forbidden" }, 403);

    private static HttpResponse NotAllowed(string message) => Json.Make(new JObject { ["error"] = "not_allowed_by_profile", ["message"] = message }, 403);

    private static HttpResponse Invalid(string message) => Json.Make(new JObject { ["error"] = "invalid_question", ["message"] = message }, 400);

    private static HttpResponse MethodNotAllowed() => Json.Make(new JObject { ["error"] = "method_not_allowed" }, 405, [new("allow", "GET")]);

    private static HttpResponse Unavailable() => Json.Make(new JObject { ["error"] = "unavailable" }, 503);

    // ---- the question ---------------------------------------------------------------

    [GeneratedRegex(@"^(\d{1,6})d\z", RegexOptions.ECMAScript)]
    private static partial Regex Last();

    [GeneratedRegex(@"^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})\z", RegexOptions.ECMAScript)]
    private static partial Regex Range();

    [GeneratedRegex(@"^(\d{4})-(\d{2})-(\d{2})\z", RegexOptions.ECMAScript)]
    private static partial Regex Date();

    [GeneratedRegex(@"^\d{1,15}\z", RegexOptions.ECMAScript)]
    private static partial Regex Digits();

    [GeneratedRegex(@"^[=+\-@\t\r]", RegexOptions.ECMAScript)]
    private static partial Regex Formula();

    private static long RealDay(string d)
    {
        var m = Date().Match(d);
        if (m.Success)
        {
            var y = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            var mo = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
            var da = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture);
            if (mo is >= 1 and <= 12 && da >= 1 && da <= HttpText.DaysInMonth(y, mo))
            {
                return HttpText.DaysFromCivil(y, mo, da) * HttpText.DayMs;
            }
        }
        throw new BadRequest($"{d} is not a date, expected YYYY-MM-DD");
    }

    private static string? Get(List<KeyValuePair<string, string>> pairs, string key) =>
        pairs.Where(p => p.Key == key).Select(p => p.Value).FirstOrDefault();

    /// <summary>Each parameter at most once, none unknown (<c>filter.*</c> aside).</summary>
    private static void Single(List<KeyValuePair<string, string>> pairs, string[] allowed)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (key, _) in pairs)
        {
            if (!allowed.Contains(key) && !key.StartsWith("filter.", StringComparison.Ordinal))
            {
                throw new BadRequest($"unknown parameter {key}");
            }
            if (seen.Contains(key) && key is not ("dimension" or "metrics"))
            {
                throw new BadRequest($"{key} is given more than once");
            }
            seen.Add(key);
        }
    }

    private static List<string> ListOf(List<KeyValuePair<string, string>> pairs, string key)
    {
        var values = pairs.Where(p => p.Key == key).SelectMany(p => p.Value.Split(',').Select(Js.TrimJs)).ToList();
        if (values.Contains(string.Empty))
        {
            throw new BadRequest($"{key} has an empty value");
        }
        return values;
    }

    private static JObject PeriodOf(List<KeyValuePair<string, string>> pairs, long now, int cap)
    {
        var p = Get(pairs, "period");
        var from = Get(pairs, "from");
        var to = Get(pairs, "to");
        if ((p is null) == (from is null && to is null))
        {
            throw new BadRequest("give either period, or from and to");
        }
        string first, last;
        if (p is not null)
        {
            var days = Last().Match(p);
            var range = Range().Match(p);
            if (days.Success)
            {
                var n = long.Parse(days.Groups[1].Value, CultureInfo.InvariantCulture);
                if (n < 1)
                {
                    throw new BadRequest("period must cover at least one day");
                }
                var today = now / HttpText.DayMs * HttpText.DayMs;
                first = HttpText.IsoDay(today - (n * HttpText.DayMs));
                last = HttpText.IsoDay(today - HttpText.DayMs);
            }
            else if (range.Success)
            {
                first = range.Groups[1].Value;
                last = range.Groups[2].Value;
            }
            else
            {
                throw new BadRequest("period must be <N>d or <from>..<to>");
            }
        }
        else
        {
            if (from is null || to is null)
            {
                throw new BadRequest("from and to go together");
            }
            first = from;
            last = to;
        }
        var span = ((RealDay(last) - RealDay(first)) / HttpText.DayMs) + 1;
        if (span > cap)
        {
            throw new BadRequest(
                $"the period covers {span.ToString(CultureInfo.InvariantCulture)} days; the longest allowed is {cap.ToString(CultureInfo.InvariantCulture)} (maxPeriodDays)");
        }
        return new JObject { ["from"] = first, ["to"] = last };
    }

    private static JObject ToQuestion(List<KeyValuePair<string, string>> pairs, long now, int cap)
    {
        Single(pairs, StatsParams);
        var metrics = ListOf(pairs, "metrics");
        if (metrics.Count == 0)
        {
            throw new BadRequest("metrics is required");
        }
        var q = new JObject
        {
            ["metrics"] = metrics.Select(m => (object?)m).ToList(),
            ["period"] = PeriodOf(pairs, now, cap),
        };
        var dimensions = ListOf(pairs, "dimension");
        if (dimensions.Count > 0)
        {
            q["dimensions"] = dimensions.Select(d => (object?)d).ToList();
        }
        if (Get(pairs, "granularity") is { } granularity)
        {
            q["granularity"] = granularity;
        }
        var filters = new JObject();
        foreach (var (key, value) in pairs)
        {
            if (!key.StartsWith("filter.", StringComparison.Ordinal))
            {
                continue;
            }
            var dimension = key["filter.".Length..];
            if (dimension.Length == 0 || value.Length == 0)
            {
                throw new BadRequest($"{key} needs a dimension and a value");
            }
            if (filters.Has(dimension) || ObjectPrototype.Contains(dimension))
            {
                throw new BadRequest($"{key} is given more than once");
            }
            filters[dimension] = new List<object?> { value };
        }
        if (filters.Keys.Count > 0)
        {
            q["filters"] = filters;
        }
        return q;
    }

    /// <summary>An RFC 4180 cell; a leading <c>= + - @ TAB CR</c> is defused against formulas.</summary>
    public static string CsvCell(string value)
    {
        var safe = Formula().IsMatch(value) ? $"'{value}" : value;
        return safe.AsSpan().IndexOfAny("\",\r\n") >= 0 ? $"\"{safe.Replace("\"", "\"\"", StringComparison.Ordinal)}\"" : safe;
    }

    private static long? NumberParam(List<KeyValuePair<string, string>> pairs, string key, long min, long max)
    {
        var v = Get(pairs, key);
        if (v is null)
        {
            return null;
        }
        if (Digits().IsMatch(v) && long.Parse(v, CultureInfo.InvariantCulture) is var n && n >= min && n <= max)
        {
            return n;
        }
        throw new BadRequest($"{key} must be an integer from {min.ToString(CultureInfo.InvariantCulture)} to {max.ToString(CultureInfo.InvariantCulture)}");
    }

    // ---- the endpoints ------------------------------------------------------------

    private async ValueTask<bool> CanAsync(object req, ZaehlwerkAction action) =>
        _deps.Authorize is { } authorize && await authorize(req, action).ConfigureAwait(false);

    private string Actor(object req, HandlerContext ctx)
    {
        if (!string.IsNullOrEmpty(ctx.Actor))
        {
            return ctx.Actor;
        }
        var id = _deps.Identify?.Invoke(req);
        return string.IsNullOrEmpty(id) ? "anonymous" : id;
    }

    private async Task<HttpResponse> MetaAsync(object req, CancellationToken ct)
    {
        var profile = _cfg.Profile;
        var rights = new JObject
        {
            ["view"] = true,
            ["admin"] = await CanAsync(req, ZaehlwerkAction.Admin).ConfigureAwait(false),
            ["audit"] = await CanAsync(req, ZaehlwerkAction.Audit).ConfigureAwait(false),
        };
        var status = await _deps.Status(ct).ConfigureAwait(false);
        var hour = profile.TimeResolution == TimeResolution.Hour && profile.RollupHour.Enabled;
        var collector = _cfg.Collector;
        var rawDays = _cfg.Retention.RawDays is { } d
            ? (object)d
            : profile.RawRetention.IsDayClose ? "day_close" : profile.RawRetention.Days;
        return Json.Make(new JObject
        {
            ["profile"] = _cfg.ProfileId,
            ["app"] = _cfg.App,
            ["metrics"] = new List<object?> { "events", "visitors", "visitor_days" },
            ["dimensions"] = _deps.Query.Dimensions.Select(x => (object?)x).ToList(),
            ["modules"] = new JObject { ["depth"] = _cfg.ModuleDepth },
            ["granularities"] = hour ? new List<object?> { "day", "hour" } : new List<object?> { "day" },
            ["k"] = _deps.Query.K,
            ["max_period_days"] = _cfg.MaxPeriodDays,
            ["retention"] = new JObject
            {
                ["raw_days"] = rawDays,
                ["rollup_hour_months"] = hour ? (object?)(_cfg.Retention.RollupHourMonths ?? profile.RollupHour.RetentionMonths) : null,
                ["rollup_day_months"] = _cfg.Retention.RollupDayMonths ?? profile.RollupDay.RetentionMonths,
            },
            ["last_day_close"] = status.LastDayClose,
            ["day_close_overdue"] = status.DayCloseOverdue,
            ["rights"] = rights,
            ["access_log"] = _cfg.AccessLog,
            ["access_log_exportable"] = _cfg.AccessLog && profile.AccessLog.Exportable,
            ["collector"] = collector is not null,
            ["collector_rejected"] = await _deps.Rejected(ct).ConfigureAwait(false),
            ["routes"] = (collector?.Routes ?? []).Select(r => (object?)r).ToList(),
            ["events"] = Js.SortedUnique([.. _cfg.Props.Keys, .. _cfg.Events]).Select(e => (object?)e).ToList(),
        });
    }

    private async Task<HttpResponse> StatsAsync(object req, List<KeyValuePair<string, string>> pairs, HandlerContext ctx, CancellationToken ct)
    {
        var question = ToQuestion(pairs, _deps.Now(), _cfg.MaxPeriodDays);
        var actor = Actor(req, ctx);
        var answer = await _deps.Query.AskAsync(actor, question, ct).ConfigureAwait(false);
        if (answer is not Refusal refusal)
        {
            return Json.Make(answer.ToTree());
        }
        return Json.Make(
            new JObject { ["error"] = refusal.Error, ["message"] = refusal.Detail },
            refusal.Error == "invalid_question" ? 400 : 403);
    }

    private async Task<HttpResponse> AccessLogAsync(object req, List<KeyValuePair<string, string>> pairs, HandlerContext ctx, CancellationToken ct)
    {
        Single(pairs, ["limit", "before", "format", "actor", "outcome"]);
        var format = Get(pairs, "format") ?? "json";
        if (format is not ("json" or "csv"))
        {
            throw new BadRequest("format must be json or csv");
        }
        var limit = (int)(NumberParam(pairs, "limit", 1, MaxLimit) ?? DefaultLimit);
        var before = NumberParam(pairs, "before", 1, MaxSafeInteger);
        var actorFilter = Get(pairs, "actor");
        if (actorFilter == string.Empty)
        {
            throw new BadRequest("actor must not be empty");
        }
        var outcome = Get(pairs, "outcome");
        if (outcome is not null && !Outcomes.Contains(outcome))
        {
            throw new BadRequest($"outcome must be one of {string.Join(", ", Outcomes)}");
        }
        var actor = Actor(req, ctx);
        var shape = new JObject { ["format"] = format, ["limit"] = (double)limit };
        if (before is { } b)
        {
            shape["before"] = (double)b;
        }
        if (actorFilter is not null)
        {
            shape["actor"] = actorFilter;
        }
        if (outcome is not null)
        {
            shape["outcome"] = outcome;
        }
        var refused = !_cfg.AccessLog
            ? "the access log is off"
            : format == "csv" && !_cfg.Profile.AccessLog.Exportable
                ? "the profile does not offer the access-log export"
                : null;
        if (refused is not null)
        {
            // Refused reads are handed to OnAccess (and logged, when the log is on)
            // like refused questions.
            await _deps.Query.LogReadAsync(actor, shape, "not_allowed_by_profile", ct).ConfigureAwait(false);
            return NotAllowed(refused);
        }
        await _deps.Query.LogReadAsync(actor, shape, "answered", ct).ConfigureAwait(false);
        var rows = await _deps.Store.ReadAccessAsync(_cfg.App, limit + 1, before, actorFilter, outcome, ct).ConfigureAwait(false);
        var page = rows.Take(limit).ToList();
        var next = rows.Count > limit && page.Count > 0 ? page[^1].Id.ToString(CultureInfo.InvariantCulture) : null;
        if (format == "json")
        {
            return Json.Make(new JObject
            {
                ["entries"] = page.Select(r => (object?)new JObject
                {
                    ["at"] = HttpText.IsoTime(r.At),
                    ["actor"] = r.Actor,
                    ["action"] = r.Action,
                    ["outcome"] = r.Outcome,
                    ["question"] = r.Question,
                }).ToList(),
                ["next"] = next,
            });
        }
        var lines = new List<string> { string.Join(',', CsvColumns) };
        foreach (var r in page)
        {
            string[] cells = [HttpText.IsoTime(r.At), r.Actor, r.Action, r.Outcome, r.Question];
            lines.Add(string.Join(',', cells.Select(CsvCell)));
        }
        List<KeyValuePair<string, string>> headers =
        [
            new("content-type", "text/csv; charset=utf-8"),
            new("content-disposition", "attachment; filename=\"zaehlwerk-access-log.csv\""),
            new("cache-control", "no-store"),
        ];
        if (next is not null)
        {
            headers.Add(new("x-zaehlwerk-next", next));
        }
        return new HttpResponse(200, headers, Encoding.UTF8.GetBytes(string.Join("\r\n", lines) + "\r\n"));
    }

    // ---- routing --------------------------------------------------------------------

    /// <summary>
    /// Answers one request. Never throws for a failure of the request itself: a
    /// failure is a 500, and a handler that is closed answers 503 where it would have
    /// answered anything but 404 or 405.
    /// </summary>
    public async Task<HttpResponse> HandleAsync(HttpRequest request, HandlerContext ctx, CancellationToken ct)
    {
        try
        {
            var response = await RouteAsync(request, ctx, ct).ConfigureAwait(false);
            // Defence in depth: no header may carry a line break, whatever put it there.
            if (response.Headers.Any(h => HttpText.HasLineBreak(h.Key) || HttpText.HasLineBreak(h.Value)))
            {
                throw new InvalidOperationException("zaehlwerk: a response header has a line break");
            }
            return response;
        }
        catch (BadRequest e)
        {
            return Invalid(e.Message);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception)
        {
            return _deps.IsClosed() ? Unavailable() : Json.Make(new JObject { ["error"] = "internal" }, 500);
        }
    }

    private async Task<HttpResponse> RouteAsync(HttpRequest request, HandlerContext ctx, CancellationToken ct)
    {
        var path = request.Path;
        var method = HttpText.NormalizeMethod(request.Method);
        var query = request.Query is { } text && text.StartsWith('?') ? text[1..] : request.Query;
        if (path == $"{_prefix}/collect" && _deps.Collect is { } collect)
        {
            if (_deps.IsClosed())
            {
                return Unavailable();
            }
            await _deps.Begin().ConfigureAwait(false);
            return await collect.HandleAsync(request, HttpText.MergeHeaders(request.Headers), ctx, ct).ConfigureAwait(false);
        }
        if (_dashboard.Match(path) is { } file)
        {
            if (method != "GET")
            {
                return MethodNotAllowed();
            }
            if (_deps.IsClosed())
            {
                return Unavailable();
            }
            return _dashboard.Serve(file, request.Header("if-none-match"), query);
        }
        if (!_paths.TryGetValue(path, out var endpoint))
        {
            return Json.Make(new JObject { ["error"] = "not_found" }, 404);
        }
        if (method != "GET")
        {
            return MethodNotAllowed();
        }
        if (_deps.IsClosed())
        {
            return Unavailable();
        }
        var req = ctx.Request ?? request;
        var allowed = endpoint == "access-log"
            ? await CanAsync(req, ZaehlwerkAction.Audit).ConfigureAwait(false) || await CanAsync(req, ZaehlwerkAction.Admin).ConfigureAwait(false)
            : await CanAsync(req, ZaehlwerkAction.View).ConfigureAwait(false);
        if (!allowed)
        {
            return Forbidden();
        }
        await _deps.Begin().ConfigureAwait(false);
        if (endpoint == "meta")
        {
            return await MetaAsync(req, ct).ConfigureAwait(false);
        }
        var pairs = HttpText.ParseQuery(query);
        return endpoint == "stats"
            ? await StatsAsync(req, pairs, ctx, ct).ConfigureAwait(false)
            : await AccessLogAsync(req, pairs, ctx, ct).ConfigureAwait(false);
    }
}
