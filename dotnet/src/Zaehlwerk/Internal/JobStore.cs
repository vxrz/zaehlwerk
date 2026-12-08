using System.Globalization;

namespace Zaehlwerk.Internal;

/// <summary>One hourly rollup row to write: an absolute count, never an increment.</summary>
internal sealed record HourRollupRow(
    string App,
    string Kind,
    string Name,
    string Props,
    string ReferrerHost,
    string Country,
    string Device,
    long Events);

/// <summary>One group of a day's raw events: dimensions, visitor hash and count.</summary>
internal sealed record DayGroup(
    string App,
    string Kind,
    string Name,
    string Props,
    string ReferrerHost,
    string Country,
    string Device,
    string? Visitor,
    long Events);

/// <summary>One <c>rollup_day</c> row to write: absolute values, never increments.</summary>
internal sealed record DayRollupRow(
    string App,
    string Grouping,
    string Kind,
    string Name,
    string Props,
    string ReferrerHost,
    string Country,
    string Device,
    long Events,
    long? Visitors);

/// <summary>What day close removes besides the salt: the closed days' raw events, only their visitor hashes, or nothing.</summary>
internal enum DayPurge
{
    None,
    Events,
    Hashes,
}

/// <summary>What the jobs need from the database. Every statement goes through the executor's one-at-a-time gate.</summary>
internal sealed class JobStore(SqlExecutor db, string prefix)
{
    private const long HourMs = 3_600_000;
    private const long DayMs = 86_400_000;
    private const string Dims = "kind, name, props, referrer_host, country, device";

    /// <summary>The meta value of <paramref name="name"/>, or null when there is none.</summary>
    public async Task<string?> GetMetaAsync(string name, CancellationToken ct = default) =>
        (await db.GetAsync($"SELECT value FROM {prefix}meta WHERE name = ?", [name], ct).ConfigureAwait(false))?["value"] as string;

    /// <summary>Smallest raw event <c>ts &gt;= fromMs</c> (optionally of one app), if any.</summary>
    public async Task<long?> FirstEventAtOrAfterAsync(long fromMs, string? app = null, CancellationToken ct = default)
    {
        var row = await db.GetAsync(
            $"SELECT MIN(ts) AS ts FROM {prefix}events WHERE ts >= ?{AppClause(app)}",
            [fromMs, .. AppParam(app)],
            ct).ConfigureAwait(false);
        return row?["ts"] is { } ts ? Convert.ToInt64(ts, CultureInfo.InvariantCulture) : null;
    }

    /// <summary>
    /// In one transaction: aggregates the raw events of <c>[bucket, bucket + 1h)</c>,
    /// upserts them into <c>rollup_hour</c> as absolute counts, then moves the
    /// meta watermark forward to <paramref name="bucket"/> (never backwards).
    /// </summary>
    public async Task<int> RollupHourAsync(long bucket, string watermark, long now, string? app = null, CancellationToken ct = default)
    {
        var written = 0;
        await db.TxAsync(
            async tx =>
            {
                var groups = await tx.AllAsync(
                    $"SELECT app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, COUNT(*) AS events FROM {prefix}events WHERE ts >= ? AND ts < ?{AppClause(app)} GROUP BY app, kind, name, props, referrer_host, country, device",
                    [bucket, bucket + HourMs, .. AppParam(app)],
                    ct).ConfigureAwait(false);
                var rows = MergeGroups(groups);
                foreach (var r in rows)
                {
                    await tx.RunAsync(
                        $"INSERT INTO {prefix}rollup_hour (bucket, app, {Dims}, events) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, bucket, kind, name, props, referrer_host, country, device) DO UPDATE SET events = excluded.events",
                        [bucket, r.App, r.Kind, r.Name, r.Props, r.ReferrerHost, r.Country, r.Device, r.Events],
                        ct).ConfigureAwait(false);
                }
                await tx.RunAsync(AdvanceSql, [watermark, bucket.ToString(CultureInfo.InvariantCulture), now], ct).ConfigureAwait(false);
                written = rows.Count;
            },
            ct).ConfigureAwait(false);
        return written;
    }

    private string AdvanceSql =>
        $"INSERT INTO {prefix}meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN CAST({prefix}meta.value AS BIGINT) < CAST(excluded.value AS BIGINT) THEN excluded.value ELSE {prefix}meta.value END, updated_at = excluded.updated_at";

    /// <summary>Adds <paramref name="by"/> to a numeric meta value, starting from 0; one statement.</summary>
    public async Task BumpMetaAsync(string name, long by, long now, CancellationToken ct = default) =>
        await db.RunAsync(
            $"INSERT INTO {prefix}meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CAST(CAST({prefix}meta.value AS BIGINT) + CAST(excluded.value AS BIGINT) AS TEXT), updated_at = excluded.updated_at",
            [name, by.ToString(CultureInfo.InvariantCulture), now],
            ct).ConfigureAwait(false);

    /// <summary>Moves a numeric meta value forward only (<c>max</c>).</summary>
    public async Task AdvanceMetaAsync(string name, long value, long now, CancellationToken ct = default) =>
        await db.RunAsync(AdvanceSql, [name, value.ToString(CultureInfo.InvariantCulture), now], ct).ConfigureAwait(false);

    public async Task<int> DeleteRollupHourBeforeAsync(long ms, string? app = null, CancellationToken ct = default) =>
        await db.RunAsync($"DELETE FROM {prefix}rollup_hour WHERE bucket < ?{AppClause(app)}", [ms, .. AppParam(app)], ct).ConfigureAwait(false);

    public async Task<int> DeleteRollupDayBeforeAsync(string day, string? app = null, CancellationToken ct = default) =>
        await db.RunAsync($"DELETE FROM {prefix}rollup_day WHERE day < ?{AppClause(app)}", [day, .. AppParam(app)], ct).ConfigureAwait(false);

    public async Task<int> DeleteEventsBeforeAsync(long ms, string? app = null, CancellationToken ct = default) =>
        await db.RunAsync($"DELETE FROM {prefix}events WHERE ts < ?{AppClause(app)}", [ms, .. AppParam(app)], ct).ConfigureAwait(false);

    /// <summary>
    /// In one transaction: claims <paramref name="day"/> by moving the meta value
    /// <paramref name="marker"/> forward to it, reads the day's raw events grouped
    /// by dimensions and visitor, upserts the rows <paramref name="build"/> makes
    /// from them into <c>rollup_day</c>, deletes the salts of <paramref name="day"/>
    /// and earlier and purges as <paramref name="purge"/> says up to the end of the
    /// day. Returns the number of rows written, or null when the marker is
    /// already at or after the day (closed by another run; nothing is done).
    /// </summary>
    public async Task<int?> CloseDayAsync(string day, string marker, Func<IReadOnlyList<DayGroup>, IReadOnlyList<DayRollupRow>> build, DayPurge purge, long now, CancellationToken ct = default)
    {
        int? written = null;
        await db.TxAsync(
            async tx =>
            {
                // The marker row exists before the claim; '' sorts before every day.
                await tx.RunAsync($"INSERT INTO {prefix}meta (name, value, updated_at) VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING", [marker, now], ct).ConfigureAwait(false);
                // Takes the row lock: a concurrent claim of the same day waits,
                // then sees the new value and changes nothing.
                var claimed = await tx.RunAsync(
                    $"UPDATE {prefix}meta SET value = ?, updated_at = ? WHERE name = ? AND (value IS NULL OR value < ?)",
                    [day, now, marker, day],
                    ct).ConfigureAwait(false);
                if (claimed == 0)
                {
                    return;
                }
                var end = DayEnd(day);
                var groups = await tx.AllAsync(
                    $"SELECT app, kind, name, props, COALESCE(referrer_host, '') AS referrer_host, COALESCE(country, '') AS country, device, visitor, COUNT(*) AS events FROM {prefix}events WHERE ts >= ? AND ts < ? GROUP BY app, kind, name, props, referrer_host, country, device, visitor",
                    [end - DayMs, end],
                    ct).ConfigureAwait(false);
                var rows = build([.. groups.Select(ToDayGroup)]);
                foreach (var r in rows)
                {
                    await tx.RunAsync(
                        $"INSERT INTO {prefix}rollup_day (day, app, grouping, {Dims}, events, visitors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (app, day, grouping, kind, name, props, referrer_host, country, device) DO UPDATE SET events = excluded.events, visitors = excluded.visitors",
                        [day, r.App, r.Grouping, r.Kind, r.Name, r.Props, r.ReferrerHost, r.Country, r.Device, r.Events, r.Visitors],
                        ct).ConfigureAwait(false);
                }
                await tx.RunAsync($"DELETE FROM {prefix}salt WHERE day <= ?", [day], ct).ConfigureAwait(false);
                if (PurgeSql(purge) is { } sql)
                {
                    await tx.RunAsync(sql, [end], ct).ConfigureAwait(false);
                }
                written = rows.Count;
            },
            ct).ConfigureAwait(false);
        return written;
    }

    /// <summary>Moves a <c>YYYY-MM-DD</c> meta value forward only.</summary>
    public async Task AdvanceDayAsync(string name, string day, long now, CancellationToken ct = default) =>
        await db.RunAsync(
            $"INSERT INTO {prefix}meta (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN {prefix}meta.value IS NULL OR {prefix}meta.value < excluded.value THEN excluded.value ELSE {prefix}meta.value END, updated_at = excluded.updated_at",
            [name, day, now],
            ct).ConfigureAwait(false);

    /// <summary>
    /// Deletes the salts of <paramref name="day"/> and earlier and purges as
    /// <paramref name="purge"/> says up to the end of the day: late arrivals
    /// for days already closed.
    /// </summary>
    public async Task<(int Salts, int Events)> PurgeThroughAsync(string day, DayPurge purge, CancellationToken ct = default)
    {
        var salts = await db.RunAsync($"DELETE FROM {prefix}salt WHERE day <= ?", [day], ct).ConfigureAwait(false);
        var events = PurgeSql(purge) is { } sql ? await db.RunAsync(sql, [DayEnd(day)], ct).ConfigureAwait(false) : 0;
        return (salts, events);
    }

    /// <summary>
    /// Takes the lease <paramref name="name"/> for <paramref name="owner"/> until
    /// <paramref name="expiresAt"/> when it is free, released or expired at
    /// <paramref name="now"/>; one statement, so one of several concurrent callers wins.
    /// </summary>
    public async Task<bool> AcquireLeaseAsync(string name, string owner, long now, long expiresAt, CancellationToken ct = default) =>
        // Only a free (NULL) or expired lease is taken over; no row changes otherwise.
        await db.RunAsync(
            $"INSERT INTO {prefix}meta (name, value, expires_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at WHERE {prefix}meta.expires_at IS NULL OR {prefix}meta.expires_at <= ?",
            [name, owner, expiresAt, now, now],
            ct).ConfigureAwait(false) == 1;

    /// <summary>Releases the lease <paramref name="name"/> if <paramref name="owner"/> still holds it.</summary>
    public async Task ReleaseLeaseAsync(string name, string owner, long now, CancellationToken ct = default) =>
        await db.RunAsync($"UPDATE {prefix}meta SET expires_at = NULL, updated_at = ? WHERE name = ? AND value = ?", [now, name, owner], ct).ConfigureAwait(false);

    private string? PurgeSql(DayPurge purge) => purge switch
    {
        DayPurge.Events => $"DELETE FROM {prefix}events WHERE ts < ?",
        DayPurge.Hashes => $"UPDATE {prefix}events SET visitor = NULL WHERE ts < ? AND visitor IS NOT NULL",
        _ => null,
    };

    private static string AppClause(string? app) => app is null ? string.Empty : " AND app = ?";

    private static object?[] AppParam(string? app) => app is null ? [] : [app];

    /// <summary>The end of a UTC day <c>YYYY-MM-DD</c>, exclusive, in ms.</summary>
    public static long DayEnd(string day) => DayStart(day) + DayMs;

    /// <summary>The start of a UTC day <c>YYYY-MM-DD</c> in ms.</summary>
    public static long DayStart(string day) =>
        new DateTimeOffset(DateTime.ParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal)).ToUnixTimeMilliseconds();

    /// <summary>The UTC day <c>YYYY-MM-DD</c> of a time in ms.</summary>
    public static string ToDay(long ms) =>
        DateTimeOffset.FromUnixTimeMilliseconds(ms).UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string Str(SqlRow r, string c) => Convert.ToString(r[c], CultureInfo.InvariantCulture) ?? string.Empty;

    private static long Num(SqlRow r, string c) => Convert.ToInt64(r[c], CultureInfo.InvariantCulture);

    /// <summary>Canonical JSON of stored props: keys sorted, the way JavaScript writes them; <c>''</c> for none.</summary>
    public static string CanonicalProps(object? props)
    {
        if (props is null or "")
        {
            return string.Empty;
        }
        var parsed = props is string text ? JsonTree.Parse(text) : props;
        if (parsed is not JObject obj || obj.Keys.Count == 0)
        {
            return string.Empty;
        }
        var sorted = new JObject();
        foreach (var key in obj.Keys.Order(StringComparer.Ordinal))
        {
            sorted[key] = obj[key];
        }
        return Js.Stringify(sorted);
    }

    /// <summary>Merges aggregated raw groups by canonical key, sorted for a stable lock order.</summary>
    private static List<HourRollupRow> MergeGroups(List<SqlRow> rows)
    {
        var merged = new SortedDictionary<string, HourRollupRow>(StringComparer.Ordinal);
        foreach (var r in rows)
        {
            var row = new HourRollupRow(
                Str(r, "app"),
                Str(r, "kind"),
                Str(r, "name"),
                CanonicalProps(r["props"]),
                Str(r, "referrer_host"),
                Str(r, "country"),
                Str(r, "device"),
                Num(r, "events"));
            var key = Js.Stringify(new List<object?> { row.App, row.Kind, row.Name, row.Props, row.ReferrerHost, row.Country, row.Device });
            merged[key] = merged.TryGetValue(key, out var have) ? have with { Events = have.Events + row.Events } : row;
        }
        return [.. merged.Values];
    }

    private static DayGroup ToDayGroup(SqlRow r) =>
        new(
            Str(r, "app"),
            Str(r, "kind"),
            Str(r, "name"),
            CanonicalProps(r["props"]),
            Str(r, "referrer_host"),
            Str(r, "country"),
            Str(r, "device"),
            r["visitor"] as string,
            Num(r, "events"));
}
