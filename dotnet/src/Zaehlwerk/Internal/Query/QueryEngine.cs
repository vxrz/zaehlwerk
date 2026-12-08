using System.Globalization;

namespace Zaehlwerk.Internal.Query;

/// <summary>What the query layer needs from the configuration.</summary>
internal sealed record QueryConfig(
    string ProfileId,
    Profile Profile,
    string App,
    Store Store,
    int K,
    IReadOnlySet<string> PropKeys,
    IReadOnlyList<string> EventsWithoutPerson,
    bool Country,
    int ModuleDepth,
    bool AccessLog,
    Func<AccessEntry, Task>? OnAccess,
    Func<long> Now);

/// <summary>
/// The one query function every consumer goes through (port of
/// <c>query/ask.ts</c>): checks a question, logs it, then answers it from the
/// rollups with day-cell suppression.
/// </summary>
internal sealed class QueryEngine
{
    private const long HourMs = 3_600_000;
    private const long DayMs = 86_400_000;
    private const char Sep = '\0';
    private static readonly string[] Bucket = ["bucket"];

    private readonly QueryConfig _config;
    private readonly PlanRules _rules;

    public QueryEngine(QueryConfig config)
    {
        _config = config;
        _rules = new PlanRules(config.Profile, config.PropKeys, config.Profile.Country.Allowed && config.Country, config.ModuleDepth);
        Dimensions = Planner.AllowedDimensions(_rules);
    }

    /// <summary>The profile's k as applied to every answer.</summary>
    public int K => _config.K;

    /// <summary>The dimensions questions may use, by the same rules <see cref="AskAsync"/> applies.</summary>
    public IReadOnlyList<string> Dimensions { get; }

    /// <summary>
    /// Answers one question for <paramref name="actor"/>. The question is logged
    /// and handed to <c>OnAccess</c> first; if either fails, the error propagates
    /// and nothing is answered.
    /// </summary>
    public async Task<AskResult> AskAsync(string actor, object? question, CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(actor))
        {
            throw new ArgumentException("actor must be a non-empty string", nameof(actor));
        }
        Plan p;
        try
        {
            p = Planner.Make(question, _rules);
        }
        catch (QueryRefusal e)
        {
            await RecordAsync(actor, question, e.Code, "stats", ct).ConfigureAwait(false);
            return new Refusal(e.Code, e.Message);
        }
        await RecordAsync(actor, question, "answered", "stats", ct).ConfigureAwait(false);
        var body = p.Granularity == "hour"
            ? await AnswerHoursAsync(p, ct).ConfigureAwait(false)
            : await AnswerDaysAsync(p, ct).ConfigureAwait(false);
        var hide = _config.Profile.SuppressedRows == SuppressedRows.Hide;
        if (hide)
        {
            body = HideSuppressed(body, p);
        }
        return new Answer(
            _config.ProfileId,
            hide ? "hide" : "show",
            _config.K,
            body.Rows,
            body.Suppressed,
            body.Partial);
    }

    /// <summary>
    /// Records a read of the access log itself (<c>action</c> <c>access_log</c>) the same
    /// way as a question: written to the log when it is on, handed to <c>OnAccess</c>.
    /// </summary>
    public Task LogReadAsync(string actor, object? shape, string outcome = "answered", CancellationToken ct = default) =>
        RecordAsync(actor, shape, outcome, "access_log", ct);

    private async Task RecordAsync(string actor, object? question, string outcome, string action, CancellationToken ct)
    {
        var shape = Js.Stringify(ShapeOf(question));
        var entry = new AccessEntry(_config.Now(), _config.App, actor, action, shape, outcome);
        if (_config.AccessLog)
        {
            await _config.Store.InsertAccessAsync(new AccessRow(entry.At, entry.App, actor, action, shape, outcome), ct).ConfigureAwait(false);
        }
        if (_config.OnAccess is { } onAccess)
        {
            await onAccess(entry).ConfigureAwait(false);
        }
    }

    /// <summary>A JSON-safe copy of the question as asked (<c>JSON.parse(JSON.stringify(q ?? null))</c>), or null.</summary>
    private static object? ShapeOf(object? question)
    {
        try
        {
            return JsonTree.Parse(Js.Stringify(question));
        }
        catch (Exception e) when (e is ArgumentException or System.Text.Json.JsonException or InvalidOperationException or InsufficientExecutionStackException)
        {
            return null;
        }
    }

    private sealed class Body
    {
        public List<IReadOnlyDictionary<string, object?>> Rows { get; set; } = [];

        public List<SuppressedCell> Suppressed { get; set; } = [];

        public List<IReadOnlyDictionary<string, string>> Partial { get; set; } = [];
    }

    /// <summary>
    /// <c>suppressed_rows: hide</c> (decision 0007): the same suppression, but the
    /// fully suppressed rows are left out, and neither they, their number nor
    /// partial days can be read from the answer.
    /// </summary>
    private static Body HideSuppressed(Body body, Plan p)
    {
        string Key<T>(IReadOnlyDictionary<string, T> cell) =>
            string.Join(Sep, Bucket.Concat(p.Dimensions).Select(d => cell.TryGetValue(d, out var v) && v is not null ? Convert.ToString(v, CultureInfo.InvariantCulture) : string.Empty));
        var gone = body.Suppressed.Select(s => Key(s.Cell)).ToHashSet(StringComparer.Ordinal);
        return new Body { Rows = [.. body.Rows.Where(r => !gone.Contains(Key(r)))] };
    }

    private sealed class DayCell(string day, string key, IReadOnlyList<string> values, long? visitors, long events)
        : Cell(values, visitors, events)
    {
        public string Day { get; } = day;

        public string Key { get; } = key;
    }

    /// <summary>
    /// A member's value from a rollup row; <c>''</c> when absent. Day rows store a
    /// <c>module.&lt;depth&gt;</c> member in <c>name</c> (decision 0008); hour rows have
    /// the route, so <paramref name="moduleDepth"/> is given for them and the module
    /// is computed at that depth.
    /// </summary>
    private static string ValueOf(RollupRead row, string member, Func<object?> props, int? moduleDepth)
    {
        if (DayCloseJob.IsModuleMember(member))
        {
            if (moduleDepth is null)
            {
                return row.Name;
            }
            return row.Kind == "view" ? DayCloseJob.ModuleOf(row.Name, moduleDepth.Value) : string.Empty;
        }
        switch (member)
        {
            case "kind": return row.Kind;
            case "name": return row.Name;
            case "referrer_host": return row.ReferrerHost;
            case "country": return row.Country;
            case "device": return row.Device;
        }
        if (!member.StartsWith("prop.", StringComparison.Ordinal) || props() is not JObject obj)
        {
            return string.Empty;
        }
        var key = member["prop.".Length..];
        if (!obj.Has(key))
        {
            return string.Empty;
        }
        return obj[key] switch
        {
            null => string.Empty,
            string s => s,
            var v => Js.Stringify(v),
        };
    }

    /// <summary>
    /// The row's values for every grouped member (in plan order), or null when the
    /// row is outside the question's scope. Filters are not applied here: they pick
    /// cells only after suppression, so a filter can never reveal a cell the
    /// breakdown hides.
    /// </summary>
    private static List<string>? Scoped(RollupRead row, Plan p, int? moduleDepth = null)
    {
        object? parsed = null;
        var done = false;
        object? Props()
        {
            if (!done)
            {
                done = true;
                try
                {
                    parsed = row.Props.Length == 0 ? null : JsonTree.Parse(row.Props);
                }
                catch (Exception e) when (e is System.Text.Json.JsonException or ArgumentException or InvalidOperationException or InsufficientExecutionStackException)
                {
                    // As TypeScript's catch {}: a value that cannot be read matches nothing.
                    parsed = null;
                }
            }
            return parsed;
        }
        foreach (var (m, v) in p.Scope)
        {
            if (ValueOf(row, m, Props, moduleDepth) != v)
            {
                return null;
            }
        }
        return [.. p.Members.Select(m => ValueOf(row, m, Props, moduleDepth))];
    }

    /// <summary>Module lines: when cells group by <c>name</c>, the names of one module that share every other value form a line.</summary>
    private static List<IReadOnlyList<int>> ModuleLines(IReadOnlyList<Cell> cells, Plan p, int depth)
    {
        var at = p.Members.IndexOf("name");
        if (at < 0)
        {
            return [];
        }
        var byModule = new OrderedDictionary<string, List<int>>(StringComparer.Ordinal);
        for (var i = 0; i < cells.Count; i++)
        {
            var name = cells[i].Values[at];
            if (name.Length == 0)
            {
                continue;
            }
            var key = string.Join(Sep, cells[i].Values.Select((v, j) => j == at ? DayCloseJob.ModuleOf(name, depth) : v));
            if (!byModule.TryGetValue(key, out var line))
            {
                byModule[key] = line = [];
            }
            line.Add(i);
        }
        return [.. byModule.Values.Where(l => l.Count > 1)];
    }

    /// <summary>Picks the question's values from member values if the filters match.</summary>
    private static Func<IReadOnlyList<string>, List<string>?> Selector(Plan p)
    {
        var filters = p.Filters.Select(f => (At: p.Members.IndexOf(f.Key), f.Value)).ToList();
        var dims = p.Columns.Select(m => p.Members.IndexOf(m)).ToList();
        return values =>
        {
            foreach (var (at, v) in filters)
            {
                if (values[at] != v)
                {
                    return null;
                }
            }
            return [.. dims.Select(i => values[i])];
        };
    }

    private static OrderedDictionary<string, string> CellOf(Plan p, List<string> values, string? bucket = null)
    {
        var cell = new OrderedDictionary<string, string>(StringComparer.Ordinal);
        for (var i = 0; i < p.Dimensions.Count; i++)
        {
            cell[p.Dimensions[i]] = values[i];
        }
        if (bucket is not null)
        {
            cell["bucket"] = bucket;
        }
        return cell;
    }

    private static OrderedDictionary<string, object?> RowOf(OrderedDictionary<string, string> cell)
    {
        var row = new OrderedDictionary<string, object?>(StringComparer.Ordinal);
        foreach (var (key, value) in cell)
        {
            row[key] = value;
        }
        return row;
    }

    /// <summary><c>new Date(ms).toISOString()</c> without the milliseconds of a whole second.</summary>
    private static string Iso(long ms)
    {
        var dayNumber = ms >= 0 ? ms / DayMs : ((ms + 1) / DayMs) - 1;
        var day = Planner.CivilDay(dayNumber);
        var t = ms - (dayNumber * DayMs);
        var text = string.Create(CultureInfo.InvariantCulture, $"{day}T{t / HourMs:00}:{t / 60_000 % 60:00}:{t / 1000 % 60:00}");
        return t % 1000 == 0 ? text + "Z" : string.Create(CultureInfo.InvariantCulture, $"{text}.{t % 1000:000}Z");
    }

    private static List<string> SortKey<T>(IReadOnlyDictionary<string, T> cell, Plan p) =>
        [.. Bucket.Concat(p.Dimensions).Select(d => cell.TryGetValue(d, out var v) && v is not null ? Convert.ToString(v, CultureInfo.InvariantCulture) ?? string.Empty : string.Empty)];

    private static void SortBody(Body body, Plan p)
    {
        var order = Comparer<List<string>>.Create(Suppression.CompareMembers);
        // Stable, as Array.prototype.sort is.
        body.Rows = [.. body.Rows.OrderBy(r => SortKey(r, p), order)];
        body.Suppressed = [.. body.Suppressed.OrderBy(s => SortKey(s.Cell, p), order)];
        body.Partial = [.. body.Partial.OrderBy(c => SortKey(c, p), order)];
    }

    /// <summary>Whether a day-cell has no person behind it: it groups by <c>name</c>, its name is in <c>eventsWithoutPerson</c>, and it counts no visitor.</summary>
    private Func<DayCell, bool> WithoutPerson(Plan p)
    {
        var at = p.Members.IndexOf("name");
        var names = _config.EventsWithoutPerson.ToHashSet(StringComparer.Ordinal);
        if (at < 0 || names.Count == 0)
        {
            return _ => false;
        }
        return c => names.Contains(c.Values[at]) && (c.Visitors ?? 0) == 0;
    }

    /// <summary>Day-cells of every grouped member, with their suppression, per day.</summary>
    private async Task<(List<DayCell> Cells, Dictionary<DayCell, string> Hidden, HashSet<DayCell> Exempt)> DayCellsAsync(Plan p, CancellationToken ct)
    {
        var rows = await _config.Store.ReadRollupDayAsync(_config.App, p.Days[0], p.Days[^1], string.Join(',', p.Members), ct).ConfigureAwait(false);
        var perDay = new OrderedDictionary<string, List<DayCell>>(StringComparer.Ordinal);
        foreach (var r in rows)
        {
            if (Scoped(r, p) is not { } values)
            {
                continue;
            }
            if (!perDay.TryGetValue(r.Day, out var list))
            {
                perDay[r.Day] = list = [];
            }
            list.Add(new DayCell(r.Day, string.Join(Sep, values), values, r.Visitors, r.Events));
        }
        var hidden = new Dictionary<DayCell, string>(ReferenceEqualityComparer.Instance);
        var exempt = new HashSet<DayCell>(ReferenceEqualityComparer.Instance);
        var noPerson = WithoutPerson(p);
        foreach (var cells in perDay.Values)
        {
            var free = new HashSet<int>();
            for (var i = 0; i < cells.Count; i++)
            {
                if (noPerson(cells[i]))
                {
                    free.Add(i);
                    exempt.Add(cells[i]);
                }
            }
            foreach (var (i, reason) in Suppression.Suppress(cells, _config.K, null, ModuleLines(cells, p, _config.ModuleDepth), free))
            {
                hidden[cells[i]] = reason;
            }
        }
        return ([.. perDay.Values.SelectMany(c => c)], hidden, exempt);
    }

    private async Task<Body> AnswerDaysAsync(Plan p, CancellationToken ct)
    {
        var (cells, hidden, _) = await DayCellsAsync(p, ct).ConfigureAwait(false);
        var select = Selector(p);
        var perDayBucket = p.Granularity == "day";
        var groups = new OrderedDictionary<string, (List<string> Values, List<DayCell> Cells)>(StringComparer.Ordinal);
        foreach (var c in cells)
        {
            if (select(c.Values) is not { } values)
            {
                continue;
            }
            var g = $"{(perDayBucket ? c.Day : string.Empty)}{Sep}{string.Join(Sep, values)}";
            if (!groups.TryGetValue(g, out var group))
            {
                groups[g] = group = (values, []);
            }
            group.Cells.Add(c);
        }
        var body = new Body();
        foreach (var (values, group) in groups.Values)
        {
            var bucket = perDayBucket ? $"{group[0].Day}T00:00:00Z" : null;
            var cell = CellOf(p, values, bucket);
            var kept = group.Where(c => !hidden.ContainsKey(c)).ToList();
            var row = RowOf(cell);
            if (kept.Count == 0)
            {
                var reason = group.Any(c => hidden[c] == Reasons.BelowK) ? Reasons.BelowK : Reasons.Complementary;
                body.Suppressed.Add(new SuppressedCell(cell, reason));
                foreach (var m in p.Metrics)
                {
                    row[m] = null;
                }
            }
            else
            {
                if (kept.Count < group.Count)
                {
                    body.Partial.Add(cell);
                }
                var visitors = kept.Sum(c => c.Visitors ?? 0);
                foreach (var m in p.Metrics)
                {
                    row[m] = m == "events" ? kept.Sum(c => c.Events) : visitors;
                }
            }
            body.Rows.Add(row);
        }
        SortBody(body, p);
        return body;
    }

    private async Task<Body> AnswerHoursAsync(Plan p, CancellationToken ct)
    {
        var first = Planner.DayStartMs(Planner.DayNumber(p.Days[0])!.Value);
        var end = first + (p.Days.Count * DayMs);
        var rows = await _config.Store.ReadRollupHourAsync(_config.App, first, end, ct).ConfigureAwait(false);

        // Sum the hourly rows into hour cells of every grouped member.
        var perHour = new OrderedDictionary<long, OrderedDictionary<string, DayCell>>();
        var depth = _config.ModuleDepth;
        foreach (var r in rows)
        {
            if (Scoped(r, p, depth) is not { } values)
            {
                continue;
            }
            var key = string.Join(Sep, values);
            if (!perHour.TryGetValue(r.Bucket, out var hour))
            {
                perHour[r.Bucket] = hour = new OrderedDictionary<string, DayCell>(StringComparer.Ordinal);
            }
            if (hour.TryGetValue(key, out var c))
            {
                c.Events += r.Events;
            }
            else
            {
                hour[key] = new DayCell(Iso(r.Bucket)[..10], key, values, null, r.Events);
            }
        }

        var suppressing = _config.K > 1;
        var dayReason = new Dictionary<string, string?>(StringComparer.Ordinal);
        var dayExempt = new HashSet<string>(StringComparer.Ordinal);
        if (suppressing)
        {
            var (cells, hidden, exempt) = await DayCellsAsync(p, ct).ConfigureAwait(false);
            foreach (var c in cells)
            {
                var id = $"{c.Day}{Sep}{c.Key}";
                dayReason[id] = hidden.GetValueOrDefault(c);
                if (exempt.Contains(c))
                {
                    dayExempt.Add(id);
                }
            }
        }

        var select = Selector(p);
        var body = new Body();
        foreach (var (bucket, hour) in perHour)
        {
            var cells = hour.Values.ToList();
            var hiddenCells = new Dictionary<int, string>();
            if (suppressing)
            {
                var initial = new Dictionary<int, string>();
                var free = new HashSet<int>();
                for (var i = 0; i < cells.Count; i++)
                {
                    var id = $"{cells[i].Day}{Sep}{cells[i].Key}";
                    // A day-cell that is missing (day not closed yet) counts as empty.
                    if (!dayReason.TryGetValue(id, out var reason))
                    {
                        initial[i] = Reasons.BelowK;
                    }
                    else if (reason is not null)
                    {
                        initial[i] = reason;
                    }
                    if (dayExempt.Contains(id))
                    {
                        free.Add(i);
                    }
                }
                hiddenCells = Suppression.Suppress(cells, _config.K, initial, ModuleLines(cells, p, depth), free);
            }
            for (var i = 0; i < cells.Count; i++)
            {
                if (select(cells[i].Values) is not { } values)
                {
                    continue;
                }
                var cell = CellOf(p, values, Iso(bucket));
                var hasReason = hiddenCells.TryGetValue(i, out var reason);
                if (hasReason)
                {
                    body.Suppressed.Add(new SuppressedCell(cell, reason!));
                }
                var row = RowOf(cell);
                row["events"] = hasReason ? null : cells[i].Events;
                body.Rows.Add(row);
            }
        }
        SortBody(body, p);
        return body;
    }
}
