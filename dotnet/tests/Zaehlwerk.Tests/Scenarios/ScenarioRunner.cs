using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests.Scenarios;

/// <summary>A check of a scenario failed.</summary>
internal sealed class ScenarioFailure(int step, string kind, string message)
    : Exception($"step {step.ToString(CultureInfo.InvariantCulture)}: {message}")
{
    public int Step { get; } = step;

    public string Kind { get; } = kind;
}

/// <summary>
/// Runs a conformance scenario (spec/scenarios/README.md) against a database
/// through <see cref="ZaehlwerkService"/>: views and events through the
/// service, beacons and the meta endpoint through its HTTP handler.
/// </summary>
internal sealed partial class ScenarioRunner(JObject scenario, object profile, TestDb db)
{
    private static readonly string[] StepKeys = ["at", "ip", "user_agent", "user_id", "as_users", "expect", "view", "track", "collect", "run", "query", "scan", "configure"];
    private static readonly string[] Actions = ["view", "track", "collect", "run", "query", "scan", "configure"];
    private static readonly string[] ConfigKeys = ["app", "k", "jobs", "views", "collector", "props", "modules", "events_without_person"];

    private readonly List<string> _warnings = [];
    private long _now;
    private int _checks;

    /// <summary>Runs every step and returns the number of checks made.</summary>
    public async Task<int> RunAsync(CancellationToken ct)
    {
        var config = scenario["config"] as JObject ?? new JObject();
        foreach (var key in config.Keys.Where(k => !ConfigKeys.Contains(k)))
        {
            throw new InvalidDataException($"{Id}: the runner does not pass config.{key} on");
        }
        var steps = scenario["steps"] as List<object?> ?? throw new InvalidDataException($"{Id}: no steps");
        _now = ParseTime(steps.OfType<JObject>().Select(s => s["at"]).OfType<string>().FirstOrDefault() ?? "2026-12-01T00:00:00Z");

        await using var zw = ZaehlwerkService.Create(BaseOptions(extra: null));
        await zw.Ready;
        // The catch-up the service starts on its own must not hold a job lease when a step runs the jobs.
        await zw.IdleAsync();
        for (var i = 0; i < steps.Count; i++)
        {
            var number = i + 1;
            var step = steps[i] as JObject ?? throw new InvalidDataException($"{Id} step {number}: not an object");
            CheckShape(step, number);
            try
            {
                if (step["at"] is string at)
                {
                    _now = Math.Max(_now, ParseTime(at));
                }
                await RunStepAsync(step, zw, number, ct);
                // A request may have started day close; its effect is part of the step.
                await zw.IdleAsync();
            }
            catch (ScenarioFailure)
            {
                throw;
            }
            catch (Exception e)
            {
                throw new ScenarioFailure(number, "error", $"{e.GetType().Name}: {e.Message}");
            }
        }
        await CheckOnlyOwnTablesAsync(steps.Count);
        if (_checks == 0)
        {
            throw new ScenarioFailure(steps.Count, "none", "the scenario asserted nothing");
        }
        return _checks;
    }

    private string Id => (string)scenario["id"]!;

    private string ProfileName => profile is string s ? s : (string)((JObject)profile)["id"]!;

    private static long ParseTime(string iso) =>
        DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal).ToUnixTimeMilliseconds();

    private void CheckShape(JObject step, int number)
    {
        foreach (var key in step.Keys)
        {
            if (!StepKeys.Contains(key))
            {
                throw new InvalidDataException($"{Id} step {number}: unknown key {key}");
            }
        }
        var actions = Actions.Where(step.Has).ToList();
        if (actions.Count > 1 || (actions.Count == 0 && !step.Has("expect")))
        {
            throw new InvalidDataException($"{Id} step {number}: exactly one action or an expect is needed");
        }
    }

    // ---- configuration -------------------------------------------------

    private ZaehlwerkOptions BaseOptions(JObject? extra)
    {
        var c = scenario["config"] as JObject ?? new JObject();
        var options = new ZaehlwerkOptions
        {
            App = c["app"] as string ?? "test",
            Database = db.Options,
            Now = () => _now,
            // The meta endpoint is read as the scenario's own host would allow.
            Authorize = (_, _) => ValueTask.FromResult(true),
            OnWarning = w =>
            {
                if (extra is null)
                {
                    lock (_warnings)
                    {
                        _warnings.Add(w.Code);
                    }
                }
            },
            Jobs = (c["jobs"] as string ?? "auto") == "manual" ? JobsMode.Manual : JobsMode.Auto,
            Views = (c["views"] as string ?? "html") switch
            {
                "all" => ViewsMode.All,
                "none" => ViewsMode.None,
                _ => ViewsMode.Html,
            },
        };
        if (profile is string id)
        {
            options.Profile = id;
        }
        else
        {
            options.CustomProfile = ToCustomProfile((JObject)profile);
        }
        if (c["k"] is double k)
        {
            options.K = (int)k;
        }
        if (c["props"] is JObject props)
        {
            options.Props = props.Keys.ToDictionary(n => n, n => (IReadOnlyList<string>)[.. ((List<object?>)props[n]!).Cast<string>()], StringComparer.Ordinal);
        }
        if (c["modules"] is JObject modules)
        {
            options.Modules = new ModulesOptions { Depth = (int)(double)modules["depth"]! };
        }
        if (c["events_without_person"] is List<object?> without)
        {
            options.EventsWithoutPerson = [.. without.Cast<string>()];
        }
        if (c["collector"] is JObject collector)
        {
            options.Collector = ToCollector(collector);
        }
        if (HasIdentity(IdentitySource.UserId))
        {
            options.Identify = r => r as string;
        }
        if (extra is not null)
        {
            Apply(options, extra);
        }
        return options;
    }

    private bool HasIdentity(IdentitySource source)
    {
        var catalog = ProfileCatalog.Load();
        var resolved = profile is string id ? catalog.Get(id) : ToCustomProfile((JObject)profile).Resolve(catalog).Profile;
        return resolved.Visitor.Identity.Contains(source);
    }

    private static CollectorOptions ToCollector(JObject c)
    {
        var o = new CollectorOptions();
        if (c["routes"] is List<object?> routes)
        {
            o.Routes = [.. routes.Cast<string>()];
        }
        if (c["origins"] is List<object?> origins)
        {
            o.Origins = [.. origins.Cast<string>()];
        }
        return o;
    }

    private static CustomProfile ToCustomProfile(JObject p)
    {
        var c = new CustomProfile { Id = (string)p["id"]!, For = (string)p["for"]! };
        foreach (var key in p.Keys)
        {
            switch (key)
            {
                case "id":
                case "for":
                    break;
                case "extends":
                    c.Extends = (string)p[key]!;
                    break;
                case "k":
                    var k = (JObject)p[key]!;
                    c.K = new CustomK { Default = k["default"] is double d ? (int)d : null, Min = k["min"] is double m ? (int)m : null };
                    break;
                case "query":
                    c.SuppressedRows = (string)((JObject)p[key]!)["suppressed_rows"]! == "hide" ? SuppressedRows.Hide : SuppressedRows.Show;
                    break;
                case "time_resolution":
                    c.TimeResolution = (string)p[key]! == "hour" ? TimeResolution.Hour : TimeResolution.Day;
                    break;
                case "rollups":
                    var hour = ((JObject)p[key]!)["hour"] as JObject;
                    c.RollupHour = new CustomRollup { Enabled = hour?["enabled"] as bool? };
                    break;
                default:
                    throw new InvalidDataException($"the runner does not know the custom profile field {key}");
            }
        }
        return c;
    }

    /// <summary>
    /// The settings of a <c>configure</c> step. A name that is no setting of the
    /// C# options cannot be written in C#; the runner then reports it as the
    /// invalid setting the spec's startup refusal names.
    /// </summary>
    private static void Apply(ZaehlwerkOptions o, JObject extra)
    {
        foreach (var key in extra.Keys)
        {
            var v = extra[key];
            switch (key)
            {
                case "k": o.K = (int)(double)v!; break;
                case "accessLog": o.AccessLog = (bool)v!; break;
                case "country": o.Country = _ => null; break;
                case "identify": o.Identify = _ => null; break;
                case "collector": o.Collector = v is JObject c ? ToCollector(c) : new CollectorOptions(); break;
                case "retention":
                    var r = (JObject)v!;
                    o.Retention = new RetentionOptions
                    {
                        RawDays = r["rawDays"] is double a ? (int)a : null,
                        RollupDayMonths = r["rollupDayMonths"] is double b ? (int)b : null,
                        RollupHourMonths = r["rollupHourMonths"] is double h ? (int)h : null,
                    };
                    break;
                default:
                    throw new ZaehlwerkConfigException(key, "is not a setting");
            }
        }
    }

    // ---- steps ---------------------------------------------------------

    private sealed record Who(string? UserId, string? Ip, string? UserAgent);

    private List<Who> WhoList(JObject step)
    {
        var defaults = scenario["defaults"] as JObject;
        var ua = step["user_agent"] as string ?? defaults?["user_agent"] as string;
        if (step["as_users"] is JObject users)
        {
            var prefix = (string)users["prefix"]!;
            var count = (int)(double)users["count"]!;
            return [.. Enumerable.Range(1, count).Select(i => new Who(
                $"{prefix}{i.ToString("00", CultureInfo.InvariantCulture)}",
                $"198.51.100.{i.ToString(CultureInfo.InvariantCulture)}",
                ua))];
        }
        return [new Who(step["user_id"] as string, step["ip"] as string ?? defaults?["ip"] as string, ua)];
    }

    private static RequestContext Context(Who w, IReadOnlyDictionary<string, string>? headers = null)
    {
        var h = new Dictionary<string, string>(headers ?? new Dictionary<string, string>(), StringComparer.OrdinalIgnoreCase);
        if (w.UserAgent is not null)
        {
            h["User-Agent"] = w.UserAgent;
        }
        return new RequestContext { Headers = h, RemoteAddress = w.Ip, Request = w.UserId };
    }

    private async Task RunStepAsync(JObject step, ZaehlwerkService zw, int number, CancellationToken ct)
    {
        if (step["configure"] is JObject configure)
        {
            await ConfigureAsync(step, configure, number, ct);
        }
        else if (step["view"] is JObject view)
        {
            foreach (var w in WhoList(step))
            {
                var headers = new Dictionary<string, string>();
                if (view["referrer"] is string referrer)
                {
                    headers["Referer"] = referrer;
                }
                if (view["prefetch"] is true)
                {
                    headers["Sec-Purpose"] = "prefetch";
                }
                var context = Context(w, headers);
                await zw.RecordAsync(
                    new RecordRequest
                    {
                        Method = view["method"] as string ?? "GET",
                        Route = view["route"] as string,
                        Status = view["status"] is double s ? (int)s : 200,
                        ContentType = view["content_type"] as string ?? "text/html; charset=utf-8",
                        Headers = context.Headers,
                        RemoteAddress = context.RemoteAddress,
                        Request = context.Request,
                    },
                    ct);
            }
        }
        else if (step["collect"] is JObject collect)
        {
            await CollectAsync(step, collect, zw, number, ct);
        }
        else if (step["track"] is JObject track)
        {
            var props = track["props"] is JObject p ? p.Keys.ToDictionary(k => k, k => Plain(p[k]), StringComparer.Ordinal) : null;
            foreach (var w in WhoList(step))
            {
                await zw.TrackAsync((string)track["name"]!, props, Context(w), ct);
            }
        }
        else if (step["run"] is string)
        {
            // The core has no per-job entry point: all three jobs run, in order.
            await zw.RunJobsAsync(ct: ct);
        }
        else if (step["query"] is JObject query)
        {
            await QueryAsync(query, step["expect"] as JObject ?? throw new InvalidDataException($"{Id} step {number}: a query needs an expect"), zw, number, ct);
        }
        else if (step.Has("scan"))
        {
            await ScanAsync((List<object?>)((JObject)step["scan"]!)["forbid"]!, number);
        }
        else if (Actions.Any(step.Has))
        {
            throw new ScenarioFailure(number, "unsupported", $"the {Actions.First(step.Has)} step is not ported and the scenario is not listed as pending at this step");
        }
        else
        {
            await ExpectAsync((JObject)step["expect"]!, zw, number, ct);
        }
    }

    private const string PageOrigin = "https://scenario.example";

    private static readonly string[] BeaconKeys = ["route", "referrer", "at"];

    /// <summary>
    /// A beacon posted to <c>&lt;basePath&gt;/collect</c> from the page's own origin, or
    /// from the one the step names. Without <c>expect.rejected</c> it must be accepted
    /// (204); with it, dropped for that reason before anything is stored.
    /// </summary>
    private async Task CollectAsync(JObject step, JObject collect, ZaehlwerkService zw, int number, CancellationToken ct)
    {
        var body = new JObject();
        foreach (var key in BeaconKeys.Where(collect.Has))
        {
            body[key] = collect[key];
        }
        var rejected = (step["expect"] as JObject)?["rejected"] as string;
        foreach (var w in WhoList(step))
        {
            var headers = new List<KeyValuePair<string, string>>
            {
                new("content-type", "text/plain;charset=UTF-8"),
                new("origin", collect["origin"] as string ?? PageOrigin),
                new("sec-fetch-site", collect.Has("origin") ? "cross-site" : "same-origin"),
            };
            if (w.UserAgent is not null)
            {
                headers.Add(new("user-agent", w.UserAgent));
            }
            var res = await zw.HandleAsync(
                new HttpRequest
                {
                    Method = "POST",
                    Path = "/zw/collect",
                    Headers = headers,
                    Body = new MemoryStream(Encoding.UTF8.GetBytes(Js.Stringify(body))),
                },
                new HandlerContext { Request = w.UserId, RemoteAddress = w.Ip },
                ct);
            _checks++;
            if (rejected is null)
            {
                if (res.Status != 204)
                {
                    throw new ScenarioFailure(number, "collect", $"beacon refused with {res.Status}");
                }
                continue;
            }
            var got = res.Body.Length == 0 ? new JObject() : (JObject)JsonTree.Parse(res.Body)!;
            if (res.Status == 204 || got["error"] as string != "invalid_beacon" || got["reason"] as string != rejected)
            {
                throw new ScenarioFailure(number, "collect", $"expected rejected {rejected}, got {res.Status} {Canon(got)}");
            }
        }
    }

    /// <summary>The meta endpoint's answer holds the listed keys with the listed values.</summary>
    private async Task CheckMetaAsync(JObject want, ZaehlwerkService zw, int number, CancellationToken ct)
    {
        var res = await zw.HandleAsync(new HttpRequest { Method = "GET", Path = "/zw/api/v1/meta" }, null, ct);
        var got = (JObject)JsonTree.Parse(res.Body)!;
        foreach (var key in want.Keys)
        {
            _checks++;
            if (!got.Has(key))
            {
                throw new ScenarioFailure(number, "meta", $"meta has no key {key}");
            }
            if (Canon(got[key]) != Canon(want[key]))
            {
                throw new ScenarioFailure(number, "meta", $"meta.{key}: expected {Canon(want[key])}, got {Canon(got[key])}");
            }
        }
    }

    private static object? Plain(object? v) => v is double d && d == Math.Floor(d) && Math.Abs(d) < 1e15 ? (long)d : v;

    private static readonly string[] Listed = ["rows", "suppressed", "partial"];

    /// <summary>
    /// A query step: a refusal compares its error code only; an answer compares
    /// each scalar it names exactly and rows, suppressed and partial as multisets.
    /// </summary>
    private async Task QueryAsync(JObject query, JObject expect, ZaehlwerkService zw, int number, CancellationToken ct)
    {
        if (expect.Keys.Count != 1 || !(expect.Has("answer") || expect.Has("error")))
        {
            throw new InvalidDataException($"{Id} step {number}: a query expects answer or error");
        }
        var got = JsonTree.Parse((await zw.AskTreeAsync((string)query["actor"]!, query["question"], ct)).ToJson()) as JObject
            ?? throw new ScenarioFailure(number, "query", "the result is not an object");
        _checks++;
        if (got["error"] is string error)
        {
            if (error != expect["error"] as string)
            {
                throw new ScenarioFailure(number, "query", $"expected {Canon(expect)}, got refusal {error} ({got["detail"]})");
            }
            return;
        }
        if (expect["error"] is string refusal)
        {
            throw new ScenarioFailure(number, "query", $"expected refusal {refusal}, got an answer");
        }
        var want = (JObject)expect["answer"]!;
        foreach (var key in want.Keys)
        {
            string have, wanted;
            if (Listed.Contains(key))
            {
                have = Multiset(got[key]);
                wanted = Multiset(want[key]);
            }
            else
            {
                have = Canon(got[key]);
                wanted = Canon(want[key]);
            }
            _checks++;
            if (have != wanted)
            {
                throw new ScenarioFailure(number, "answer", $"answer {key}: expected {wanted}, got {have}");
            }
        }
    }

    private static string Multiset(object? list) =>
        list is List<object?> items
            ? "[" + string.Join(",", items.Select(i => Canon(i)).Order(StringComparer.Ordinal)) + "]"
            : Canon(list);

    private async Task ConfigureAsync(JObject step, JObject configure, int number, CancellationToken ct)
    {
        var expect = (JObject)step["expect"]!;
        string? error = null;
        string? setting = null;
        try
        {
            await using var second = ZaehlwerkService.Create(BaseOptions(configure));
            await second.Ready;
        }
        catch (ZaehlwerkConfigException e)
        {
            error = "invalid_config";
            setting = e.Setting;
        }
        ct.ThrowIfCancellationRequested();
        _checks++;
        if (expect["started"] is true)
        {
            if (error is not null)
            {
                throw new ScenarioFailure(number, "configure", $"expected a start, got {error} naming {setting}");
            }
        }
        else if (error != (string?)expect["error"] || setting != (string?)expect["setting"])
        {
            throw new ScenarioFailure(number, "configure", $"expected {expect["error"]} naming {expect["setting"]}, got {error ?? "a start"} naming {setting}");
        }
    }

    private async Task ExpectAsync(JObject expect, ZaehlwerkService zw, int number, CancellationToken ct)
    {
        if (expect["meta"] is JObject meta)
        {
            await CheckMetaAsync(meta, zw, number, ct);
        }
        if (expect["tables"] is JObject tables)
        {
            await CheckTablesAsync(tables, number);
        }
        List<string> got;
        lock (_warnings)
        {
            got = [.. _warnings];
            _warnings.Clear();
        }
        if (expect["warnings"] is List<object?> want)
        {
            _checks++;
            if (!got.Order(StringComparer.Ordinal).SequenceEqual(want.Cast<string>().Order(StringComparer.Ordinal)))
            {
                throw new ScenarioFailure(number, "warnings", $"expected warnings [{string.Join(",", want)}], got [{string.Join(",", got)}]");
            }
        }
    }

    // ---- tables --------------------------------------------------------

    private static string Physical(string logical) =>
        LogicalName().IsMatch(logical) ? $"zw_{logical[3..]}" : throw new InvalidDataException($"{logical} is not a Zählwerk table name");

    [GeneratedRegex(@"^zw_[a-z_]+\z")]
    private static partial Regex LogicalName();

    private static string Canon(object? v) => Js.CanonicalJson(v is long l ? (double)l : v);

    private async Task CheckTablesAsync(JObject tables, int number)
    {
        var loaded = new List<(string Name, List<JObject> Want, List<Dictionary<string, object?>> Have)>();
        foreach (var name in tables.Keys)
        {
            var want = ((List<object?>)tables[name]!).Cast<JObject>().ToList();
            loaded.Add((name, want, await db.AllAsync($"SELECT * FROM {Physical(name)}")));
        }
        foreach (var (name, want, have) in loaded)
        {
            _checks++;
            if (have.Count != want.Count)
            {
                throw new ScenarioFailure(number, $"tables:{name}", $"{name}: expected {want.Count} rows, found {have.Count}: found {Describe(have)}");
            }
            foreach (var row in want)
            {
                foreach (var col in row.Keys.Where(c => have.Count > 0 && !have[0].ContainsKey(c)))
                {
                    throw new ScenarioFailure(number, $"tables:{name}", $"{name} has no column {col}");
                }
            }
        }
        var items = loaded.SelectMany((t, ti) => t.Want.Select(row => (ti, row))).ToList();
        var used = loaded.Select(t => new bool[t.Have.Count]).ToList();
        if (!Solve(0, new Dictionary<string, string>(StringComparer.Ordinal)))
        {
            throw new ScenarioFailure(number, $"tables:{string.Join(",", tables.Keys)}", $"no one-to-one match; found {string.Join("; ", loaded.Select(t => $"{t.Name} {Describe(t.Have)}"))}");
        }

        bool Solve(int i, Dictionary<string, string> bind)
        {
            if (i == items.Count)
            {
                return true;
            }
            var (ti, row) = items[i];
            var have = loaded[ti].Have;
            for (var j = 0; j < have.Count; j++)
            {
                if (used[ti][j])
                {
                    continue;
                }
                var next = BindRow(row, have[j], bind);
                if (next is null)
                {
                    continue;
                }
                used[ti][j] = true;
                if (Solve(i + 1, next))
                {
                    return true;
                }
                used[ti][j] = false;
            }
            return false;
        }
    }

    private static string Describe(List<Dictionary<string, object?>> rows) =>
        "[" + string.Join(",", rows.Select(r => "{" + string.Join(",", r.Select(kv => $"{kv.Key}={Text(kv.Value)}")) + "}")) + "]";

    private static Dictionary<string, string>? BindRow(JObject expected, Dictionary<string, object?> actual, Dictionary<string, string> bind)
    {
        var next = new Dictionary<string, string>(bind, StringComparer.Ordinal);
        foreach (var col in expected.Keys)
        {
            var ev = expected[col];
            actual.TryGetValue(col, out var av);
            if (ev is string s && s.StartsWith('~'))
            {
                if (av is null)
                {
                    return null;
                }
                var value = Text(av);
                if (next.TryGetValue(s, out var seen))
                {
                    if (seen != value)
                    {
                        return null;
                    }
                    continue;
                }
                if (next.ContainsValue(value))
                {
                    return null;
                }
                next[s] = value;
            }
            else if (!Same(ev, av))
            {
                return null;
            }
        }
        return next;
    }

    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z\z")]
    private static partial Regex IsoPattern();

    private static bool IsNumber(object? a) => a is long or int or short or byte or decimal or double;

    /// <summary>Whether a stored value equals the expected one: times are integer ms in storage and ISO strings in files, JSON columns compare as values.</summary>
    private static bool Same(object? e, object? a)
    {
        switch (e)
        {
            case null:
                return a is null;
            case double d:
                return IsNumber(a) && System.Convert.ToDouble(a, CultureInfo.InvariantCulture) == d;
            case bool b:
                return a is bool ab ? ab == b : IsNumber(a) && System.Convert.ToInt64(a, CultureInfo.InvariantCulture) == (b ? 1 : 0);
            case string s when IsoPattern().IsMatch(s):
                if (IsNumber(a))
                {
                    return System.Convert.ToInt64(a, CultureInfo.InvariantCulture) == ParseTime(s);
                }
                return a is string t && (t == s || DateTimeOffset.TryParse(t, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var at) && at.ToUnixTimeMilliseconds() == ParseTime(s));
            case string s:
                return a is string t2 && t2 == s;
            default:
                if (a is not string json)
                {
                    return false;
                }
                try
                {
                    return Canon(JsonTree.Parse(json)) == Canon(e);
                }
                catch (System.Text.Json.JsonException)
                {
                    return false;
                }
        }
    }

    private static string Text(object? v) => v switch
    {
        null => "null",
        string s => s,
        byte[] b => System.Text.Encoding.UTF8.GetString(b),
        DateTime d => d.ToString("o", CultureInfo.InvariantCulture),
        IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
        _ => v.ToString() ?? string.Empty,
    };

    // ---- scan ----------------------------------------------------------

    private async Task ScanAsync(List<object?> forbid, int number)
    {
        await CheckOnlyOwnTablesAsync(number);
        foreach (var table in await db.TablesAsync())
        {
            var sb = new StringBuilder();
            foreach (var row in await db.AllAsync($"SELECT * FROM {table}"))
            {
                foreach (var value in row.Values)
                {
                    sb.Append(Text(value)).Append('\n');
                }
            }
            var text = sb.ToString().ToLowerInvariant();
            foreach (var f in forbid.Cast<string>())
            {
                _checks++;
                if (text.Contains(f.ToLowerInvariant(), StringComparison.Ordinal))
                {
                    throw new ScenarioFailure(number, "scan", $"forbidden value {f} is stored in {table}");
                }
            }
        }
    }

    /// <summary>Every table of the scenario's database must carry the prefix: the scan covers every table, so a table without it would go unscanned.</summary>
    private async Task CheckOnlyOwnTablesAsync(int number)
    {
        var foreign = (await db.TablesAsync()).Where(n => !n.StartsWith("zw_", StringComparison.Ordinal) && !n.StartsWith("sqlite_", StringComparison.Ordinal)).ToList();
        if (foreign.Count > 0)
        {
            throw new ScenarioFailure(number, "scan", $"table {string.Join(", ", foreign)} without the prefix zw_ exists");
        }
    }

    /// <summary>The scenario's profiles: ids and custom profile objects.</summary>
    public static List<object> ProfilesOf(JObject scenario) =>
        [.. ((List<object?>)scenario["profiles"]!).Select(p => p is string s ? s : (object)(JObject)p!)];

    public override string ToString() => $"{Id} {ProfileName}";
}
