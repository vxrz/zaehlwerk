using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Zaehlwerk.Internal;

/// <summary>The <c>meta</c> keys and times the jobs share.</summary>
internal static class JobKeys
{
    /// <summary>Grace after an hour or a day ends before it counts as closed; absorbs clock skew.</summary>
    public const long RollupGraceMs = 5 * 60_000;

    public const long HourMs = 3_600_000;

    public const long DayMs = 86_400_000;

    /// <summary>The bucket (ms) of the last rolled-up hour. A job scoped to one app uses <c>&lt;key&gt;/&lt;app&gt;</c>.</summary>
    public const string MetaRollupHourLast = "job/rollup_hour/last";

    /// <summary>The last closed day as <c>YYYY-MM-DD</c>. Retention keeps the raw events of every later day, and of all days while the key is empty or absent.</summary>
    public const string MetaDayCloseLast = Store.MetaDayCloseLast;

    public static string ScopedKey(string key, string? app) => app is null ? key : $"{key}/{app}";

    /// <summary>Division that rounds down, as <c>Math.floor(a / b)</c> does.</summary>
    public static long FloorDiv(long a, long b)
    {
        var q = a / b;
        return a % b != 0 && (a < 0) != (b < 0) ? q - 1 : q;
    }

    /// <summary><c>Number(text)</c> for a marker: an empty text is 0, a text that is no number is null (JavaScript's NaN).</summary>
    public static double? MarkerNumber(string text)
    {
        var t = Js.TrimJs(text);
        if (t.Length == 0)
        {
            return 0;
        }
        return double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out var n) && double.IsFinite(n) ? n : null;
    }

    /// <summary>The start of a <c>YYYY-MM-DD</c> day in ms, or null when the text is not a day (JavaScript's NaN).</summary>
    public static long? TryDayStart(string day) =>
        DateTime.TryParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var d)
            ? new DateTimeOffset(d).ToUnixTimeMilliseconds()
            : null;
}

/// <summary>Writes <c>rollup_hour</c> for every closed hour not rolled up yet (port of <c>jobs/rollup.ts</c>).</summary>
internal static class RollupJob
{
    public static async Task<RollupReport> RunAsync(JobStore jobs, Profile profile, long now, string? app = null, CancellationToken ct = default, CancellationToken stop = default)
    {
        if (!profile.RollupHour.Enabled)
        {
            return new RollupReport(true, 0, null, null);
        }
        var key = JobKeys.ScopedKey(JobKeys.MetaRollupHourLast, app);
        // The last hour that is closed: its end plus the grace is not after now.
        var lastClosed = (JobKeys.FloorDiv(now - JobKeys.RollupGraceMs, JobKeys.HourMs) * JobKeys.HourMs) - JobKeys.HourMs;

        var mark = await jobs.GetMetaAsync(key, ct).ConfigureAwait(false);
        long? watermark = null;
        if (mark is not null)
        {
            watermark = JobKeys.MarkerNumber(mark) is { } n
                ? (long)n
                : throw new ZaehlwerkStoreException("invalid_marker", $"meta {key} is not a number");
        }
        var cursor = watermark is null ? JobsTime.MinSafe : watermark.Value + JobKeys.HourMs;
        var hours = 0;
        long? from = null;
        long? to = null;

        while (true)
        {
            // Stops between hours, never inside a transaction.
            stop.ThrowIfCancellationRequested();
            var ts = await jobs.FirstEventAtOrAfterAsync(cursor, app, ct).ConfigureAwait(false);
            long? bucket = ts is null ? null : JobKeys.FloorDiv(ts.Value, JobKeys.HourMs) * JobKeys.HourMs;
            if (bucket is null || bucket > lastClosed)
            {
                // No events left in closed hours. Move the watermark over the empty
                // tail, but only once it is anchored (a first run with no events
                // has nothing to start from).
                var anchored = watermark is not null || hours > 0;
                if (anchored && lastClosed >= cursor)
                {
                    await jobs.AdvanceMetaAsync(key, lastClosed, now, ct).ConfigureAwait(false);
                    from ??= cursor;
                    to = lastClosed;
                }
                break;
            }
            await jobs.RollupHourAsync(bucket.Value, key, now, app, ct).ConfigureAwait(false);
            hours++;
            from ??= bucket;
            to = bucket;
            cursor = bucket.Value + JobKeys.HourMs;
        }
        return new RollupReport(false, hours, from, to);
    }
}

/// <summary>Time constants shared by the jobs.</summary>
internal static class JobsTime
{
    /// <summary>JavaScript's <c>Number.MIN_SAFE_INTEGER</c>, the start of "every event".</summary>
    public const long MinSafe = -9_007_199_254_740_991;
}

/// <summary>Closes the days that have ended (port of <c>jobs/day-close.ts</c>).</summary>
internal static partial class DayCloseJob
{
    /// <summary>The most dimensions one grouping holds.</summary>
    public const int MaxGrouped = 4;

    public static DayPurge PurgeOf(Profile profile)
    {
        if (profile.RawRetention.IsDayClose)
        {
            return DayPurge.Events;
        }
        return profile.Visitor.HashKept == HashKept.UntilDayClose ? DayPurge.Hashes : DayPurge.None;
    }

    [GeneratedRegex(@"^module\.[0-9]+\z")]
    private static partial Regex ModuleMember();

    public static bool IsModuleMember(string m) => ModuleMember().IsMatch(m);

    /// <summary>
    /// The module of a route template: its leading segments up to <paramref name="depth"/>,
    /// stopping at a parameter (<c>:id</c>) or a wildcard (<c>*</c>); <c>/</c> when none is taken.
    /// </summary>
    public static string ModuleOf(string route, int depth)
    {
        var taken = new List<string>();
        var path = route.StartsWith('/') ? route[1..] : route;
        foreach (var segment in path.Split('/'))
        {
            if (taken.Count >= depth || segment.Length == 0 || segment[0] is ':' or '*')
            {
                break;
            }
            taken.Add(segment);
        }
        return "/" + string.Join('/', taken);
    }

    /// <summary>Compares two strings by their UTF-8 bytes.</summary>
    public static int CompareBytes(string a, string b) =>
        Encoding.UTF8.GetBytes(a).AsSpan().SequenceCompareTo(Encoding.UTF8.GetBytes(b));

    /// <summary>Every grouping of up to four members, each sorted in byte order.</summary>
    public static List<List<string>> Groupings(IEnumerable<string> members)
    {
        var sorted = members.Distinct(StringComparer.Ordinal).ToList();
        sorted.Sort(CompareBytes);
        var output = new List<List<string>>();
        void Walk(int start, List<string> acc)
        {
            output.Add(acc);
            if (acc.Count == MaxGrouped)
            {
                return;
            }
            for (var i = start; i < sorted.Count; i++)
            {
                Walk(i + 1, [.. acc, sorted[i]]);
            }
        }
        Walk(0, []);
        return output;
    }

    /// <summary>A prop value as a dimension value: strings as they are, others as JSON.</summary>
    private static string PropValue(object? v) => v switch
    {
        null => string.Empty,
        string s => s,
        _ => Js.Stringify(v),
    };

    private static JObject ParseProps(string props) =>
        props.Length == 0 ? new JObject() : JsonTree.Parse(props) as JObject ?? new JObject();

    private static string ValueOf(DayGroup g, string m, JObject props, int depth)
    {
        if (IsModuleMember(m))
        {
            return ModuleOf(g.Name, depth);
        }
        if (m.StartsWith("prop.", StringComparison.Ordinal))
        {
            var key = m[5..];
            return props.Has(key) ? PropValue(props[key]) : string.Empty;
        }
        return m switch
        {
            "country" => g.Country,
            "device" => g.Device,
            "kind" => g.Kind,
            "name" => g.Name,
            "referrer_host" => g.ReferrerHost,
            _ => throw new ArgumentException($"unknown grouping member {m}", nameof(m)),
        };
    }

    private sealed class Cell(string app, string grouping, string kind, string name, string props, string referrerHost, string country, string device)
    {
        public HashSet<string> Visitors { get; } = new(StringComparer.Ordinal);

        public long Events { get; set; }

        public DayRollupRow ToRow(bool hashed) =>
            new(app, grouping, kind, name, props, referrerHost, country, device, Events, hashed ? Visitors.Count : null);
    }

    /// <summary>
    /// The <c>rollup_day</c> rows of one day, per the grouping contract in
    /// <c>spec/schema/README.md</c>: columns outside the grouping hold <c>''</c>,
    /// prop members are stored in <c>props</c> as canonical JSON of their
    /// dimension values, visitors are exact distinct counts. Groupings with
    /// <c>module.&lt;depth&gt;</c> hold views only, always with <c>kind</c> and never
    /// with <c>name</c>, and store the module in the <c>name</c> column.
    /// </summary>
    public static List<DayRollupRow> BuildDayRows(IReadOnlyList<DayGroup> groups, IReadOnlyList<string> baseMembers, IReadOnlySet<string> extraPropKeys, bool hashed, int moduleDepth = 1)
    {
        var parsed = groups.Select(g => ParseProps(g.Props)).ToList();
        var keys = new HashSet<string>(extraPropKeys, StringComparer.Ordinal);
        foreach (var p in parsed)
        {
            keys.UnionWith(p.Keys);
        }
        var all = Groupings([.. baseMembers, .. keys.Select(k => $"prop.{k}")])
            .Where(ms => !ms.Any(IsModuleMember) || (ms.Contains("kind") && !ms.Contains("name")))
            .ToList();
        var cells = new Dictionary<string, Cell>(StringComparer.Ordinal);
        for (var i = 0; i < groups.Count; i++)
        {
            var g = groups[i];
            var props = parsed[i];
            foreach (var members in all)
            {
                if (members.Any(IsModuleMember) && g.Kind != "view")
                {
                    continue;
                }
                var grouping = string.Join(',', members);
                string kind = string.Empty, name = string.Empty, referrerHost = string.Empty, country = string.Empty, device = string.Empty;
                var propOut = new JObject();
                foreach (var m in members)
                {
                    var v = ValueOf(g, m, props, moduleDepth);
                    if (m.StartsWith("prop.", StringComparison.Ordinal))
                    {
                        if (v.Length > 0)
                        {
                            propOut[m[5..]] = v;
                        }
                    }
                    else if (IsModuleMember(m))
                    {
                        name = v;
                    }
                    else
                    {
                        switch (m)
                        {
                            case "country": country = v; break;
                            case "device": device = v; break;
                            case "kind": kind = v; break;
                            case "name": name = v; break;
                            default: referrerHost = v; break;
                        }
                    }
                }
                // Members are in UTF-8 byte order; prop keys are written in UTF-16 order.
                var propsText = propOut.Keys.Count > 0 ? Js.Stringify(Sorted(propOut)) : string.Empty;
                var key = Js.Stringify(new List<object?> { g.App, grouping, kind, name, propsText, referrerHost, country, device });
                if (!cells.TryGetValue(key, out var cell))
                {
                    cell = new Cell(g.App, grouping, kind, name, propsText, referrerHost, country, device);
                    cells[key] = cell;
                }
                cell.Events += g.Events;
                if (g.Visitor is not null)
                {
                    cell.Visitors.Add(g.Visitor);
                }
            }
        }
        // Sorted, so concurrent writers take row locks in the same order.
        var ordered = cells.Keys.ToList();
        ordered.Sort(CompareBytes);
        return [.. ordered.Select(k => cells[k].ToRow(hashed))];
    }

    /// <summary>The object with its keys inserted in UTF-16 code-unit order (JavaScript writes integer-like keys first anyway).</summary>
    private static JObject Sorted(JObject o)
    {
        var sorted = new JObject();
        foreach (var key in o.Keys.Order(StringComparer.Ordinal))
        {
            sorted[key] = o[key];
        }
        return sorted;
    }

    /// <summary>The base members the profile allows, before prop keys.</summary>
    private static List<string> BaseMembers(Profile profile, int moduleDepth)
    {
        var m = new List<string> { "device", "kind", $"module.{moduleDepth.ToString(CultureInfo.InvariantCulture)}", "name" };
        if (profile.ReferrerHost)
        {
            m.Add("referrer_host");
        }
        if (profile.Country.Allowed)
        {
            m.Add("country");
        }
        return m;
    }

    /// <summary>
    /// Closes every day that has ended (plus the grace period) and is not closed
    /// yet: writes <c>rollup_day</c> for every grouping the profile allows, deletes
    /// the day's salt and purges raw events or visitor hashes where the profile
    /// says so, all in one transaction per day. Idempotent and safe to run
    /// concurrently: a day is claimed by moving the meta marker forward, and a
    /// closed day is never recomputed, as its raw events may be gone. Each run
    /// also deletes salts and purges raw data that arrived late for days already
    /// closed; such events are not counted.
    /// </summary>
    public static async Task<DayCloseReport> RunAsync(JobStore jobs, Profile profile, long now, IEnumerable<string> propKeys, int moduleDepth, CancellationToken ct = default, CancellationToken stop = default)
    {
        var purge = PurgeOf(profile);
        var baseMembers = BaseMembers(profile, moduleDepth);
        var extra = new HashSet<string>(propKeys, StringComparer.Ordinal);
        var hashed = profile.Visitor.Identity.Count > 0;
        IReadOnlyList<DayRollupRow> Build(IReadOnlyList<DayGroup> groups) => BuildDayRows(groups, baseMembers, extra, hashed, moduleDepth);

        // The last day that is closable: its end plus the grace is not after now.
        var lastClosable = JobStore.ToDay((JobKeys.FloorDiv(now - JobKeys.RollupGraceMs, JobKeys.DayMs) * JobKeys.DayMs) - JobKeys.DayMs);
        var mark = await jobs.GetMetaAsync(JobKeys.MetaDayCloseLast, ct).ConfigureAwait(false);
        var cursor = string.IsNullOrEmpty(mark) ? JobsTime.MinSafe : JobStore.DayEnd(mark);
        var days = 0;
        string? first = null;
        string? last = null;

        while (true)
        {
            // Stops between days, never inside a transaction.
            stop.ThrowIfCancellationRequested();
            var ts = await jobs.FirstEventAtOrAfterAsync(cursor, null, ct).ConfigureAwait(false);
            if (ts is null)
            {
                break;
            }
            var day = JobStore.ToDay(ts.Value);
            if (string.CompareOrdinal(day, lastClosable) > 0)
            {
                break;
            }
            var rows = await jobs.CloseDayAsync(day, JobKeys.MetaDayCloseLast, Build, purge, now, ct).ConfigureAwait(false);
            if (rows is not null)
            {
                days++;
                first ??= day;
                last = day;
            }
            cursor = JobStore.DayEnd(day);
        }
        // Days without events are closed by having nothing to close.
        await jobs.AdvanceDayAsync(JobKeys.MetaDayCloseLast, lastClosable, now, ct).ConfigureAwait(false);
        await jobs.PurgeThroughAsync(lastClosable, purge, ct).ConfigureAwait(false);
        return new DayCloseReport(days, first, last);
    }
}

/// <summary>Deletes rollups and raw events older than their lifetime (port of <c>jobs/retention.ts</c>).</summary>
internal static class RetentionJob
{
    /// <summary><paramref name="ms"/> minus whole calendar months in UTC; the day is clamped to the last day of the target month.</summary>
    public static long SubtractMonths(long ms, int n)
    {
        var d = DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime;
        var total = (d.Year * 12L) + (d.Month - 1) - n;
        var year = (int)JobKeys.FloorDiv(total, 12);
        var month = (int)(total - (year * 12L)) + 1;
        var day = Math.Min(d.Day, DateTime.DaysInMonth(year, month));
        var start = new DateTimeOffset(year, month, day, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();
        return start + (long)d.TimeOfDay.TotalMilliseconds;
    }

    /// <summary>
    /// Deletes rollups and raw events older than their lifetime. Raw events are
    /// also kept while an hour is not rolled up (after the rollup watermark) or a
    /// day is not closed by day close; a missing or empty marker means nothing is
    /// rolled up or closed yet, so no raw event is deleted. <c>raw_retention:
    /// day_close</c> is day close's job and is left alone here. The overrides
    /// were checked against the profile when the service was created.
    /// </summary>
    public static async Task<RetentionReport> RunAsync(JobStore jobs, Profile profile, long now, RetentionOptions overrides, string? app = null, CancellationToken ct = default)
    {
        var hourMonths = overrides.RollupHourMonths ?? profile.RollupHour.RetentionMonths;
        var dayMonths = overrides.RollupDayMonths ?? profile.RollupDay.RetentionMonths;

        var rollupHour = await jobs.DeleteRollupHourBeforeAsync(SubtractMonths(now, hourMonths), app, ct).ConfigureAwait(false);
        var dayCutoff = JobStore.ToDay(SubtractMonths(now, dayMonths));
        var rollupDay = await jobs.DeleteRollupDayBeforeAsync(dayCutoff, app, ct).ConfigureAwait(false);
        var events = 0;

        if (!profile.RawRetention.IsDayClose)
        {
            var rawDays = overrides.RawDays ?? profile.RawRetention.Days;
            var cutoff = now - (rawDays * JobKeys.DayMs);
            var usable = true;
            // Not rolled up yet: keep the raw events of every hour after the watermark.
            if (profile.RollupHour.Enabled)
            {
                var mark = await jobs.GetMetaAsync(JobKeys.ScopedKey(JobKeys.MetaRollupHourLast, app), ct).ConfigureAwait(false);
                if (mark is not null && JobKeys.MarkerNumber(mark) is { } n)
                {
                    cutoff = Math.Min(cutoff, (long)n + JobKeys.HourMs);
                }
                else
                {
                    usable = false;
                }
            }
            // Not closed yet: keep every day after the last closed one.
            var closed = await jobs.GetMetaAsync(JobKeys.MetaDayCloseLast, ct).ConfigureAwait(false);
            if (closed is not null && JobKeys.TryDayStart(closed) is { } start)
            {
                cutoff = Math.Min(cutoff, start + JobKeys.DayMs);
            }
            else
            {
                usable = false;
            }
            if (usable)
            {
                events = await jobs.DeleteEventsBeforeAsync(cutoff, app, ct).ConfigureAwait(false);
            }
        }
        return new RetentionReport(rollupHour, rollupDay, events);
    }
}
