using System.Data.Common;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Zaehlwerk.Internal;

/// <summary>A migration: its file name without <c>.sql</c> and its SQL with <c>{{prefix}}</c> placeholders.</summary>
internal sealed record Migration(string Name, string Sql);

/// <summary>A rollup row as the query layer reads it; <c>''</c> means none. <c>Day</c> is set for daily rows, <c>Bucket</c> for hourly ones.</summary>
internal sealed record RollupRead(
    string Day,
    long Bucket,
    string Kind,
    string Name,
    string Props,
    string ReferrerHost,
    string Country,
    string Device,
    long Events,
    long? Visitors);

/// <summary>One access-log entry to write.</summary>
internal sealed record AccessRow(long At, string App, string Actor, string Action, string Question, string Outcome);

/// <summary>An access-log entry as the HTTP API reads it.</summary>
internal sealed record AccessRead(long Id, long At, string Actor, string Action, string Question, string Outcome);

/// <summary>Migrations and the statements ingestion needs, over one connection.</summary>
internal sealed partial class Store : ISaltSource
{
    /// <summary>The <c>meta</c> key day close writes: the last closed day.</summary>
    public const string MetaDayCloseLast = "job/day_close/last";

    private readonly SqlExecutor _db;
    private readonly string _prefix;
    private readonly Func<long> _now;
    private readonly IReadOnlyList<Migration> _migrations;

    public Store(SqlExecutor db, string? prefix = null, Func<long>? now = null)
    {
        _db = db;
        _prefix = ValidatePrefix(prefix ?? "zw_");
        _now = now ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        _migrations = LoadMigrations(db.Dialect);
        Jobs = new JobStore(db, _prefix);
    }

    /// <summary>The statements the jobs need.</summary>
    public JobStore Jobs { get; }

    /// <summary>Checks a table prefix; every place that pastes one into SQL calls this first.</summary>
    public static string ValidatePrefix(string prefix)
    {
        if (!PrefixPattern().IsMatch(prefix))
        {
            throw new ZaehlwerkStoreException("invalid_prefix", "table prefix must match [a-z0-9_]{1,16}");
        }
        return prefix;
    }

    [GeneratedRegex(@"^[a-z0-9_]{1,16}\z", RegexOptions.ECMAScript)]
    private static partial Regex PrefixPattern();

    /// <summary>Reads <c>schema/&lt;dialect&gt;/*.sql</c> from the embedded files, in name order.</summary>
    public static List<Migration> LoadMigrations(SqlDialect dialect)
    {
        var dir = $"schema/{(dialect == SqlDialect.Postgres ? "postgres" : "sqlite")}/";
        return [.. Assets.List(dir, ".sql")
            .Order(StringComparer.Ordinal)
            .Select(file => new Migration(file[dir.Length..^".sql".Length], System.Text.Encoding.UTF8.GetString(Assets.Read(file))))];
    }

    /// <summary>Splits on a <c>;</c> at the end of a line and drops chunks that hold only comments.</summary>
    public static List<string> SplitStatements(string sql) =>
        [.. SemicolonLineEnd().Split(sql)
            .Select(s => s.Trim())
            .Where(s => CommentLine().Replace(s, string.Empty).Trim().Length > 0)];

    [GeneratedRegex(@";[ \t]*(?:\r?\n|\z)")]
    private static partial Regex SemicolonLineEnd();

    [GeneratedRegex(@"^\s*--.*$", RegexOptions.Multiline)]
    private static partial Regex CommentLine();

    /// <summary>
    /// Applies the migrations whose <c>migration/&lt;name&gt;</c> row is missing from
    /// <c>meta</c>, in name order, each in one transaction. Returns the names applied.
    /// </summary>
    public async Task<List<string>> MigrateAsync(CancellationToken ct = default)
    {
        foreach (var m in _migrations)
        {
            if (!NamePattern().IsMatch(m.Name))
            {
                throw new ZaehlwerkStoreException("invalid_migration", $"bad migration name {m.Name}");
            }
        }
        var applied = new List<string>();
        foreach (var m in _migrations.OrderBy(x => x.Name, StringComparer.Ordinal))
        {
            HashSet<string> done;
            try
            {
                done = [.. (await _db.AllAsync($"SELECT name FROM {_prefix}meta", null, ct).ConfigureAwait(false)).Select(r => (string)r["name"]!)];
            }
            catch (DbException e) when (IsMissingTable(e))
            {
                done = [];
            }
            if (done.Contains($"migration/{m.Name}"))
            {
                continue;
            }
            var statements = SplitStatements(m.Sql.Replace("{{prefix}}", _prefix, StringComparison.Ordinal));
            await _db.TxAsync(async tx =>
            {
                foreach (var statement in statements)
                {
                    await tx.RunAsync(statement, null, ct).ConfigureAwait(false);
                }
            }, ct).ConfigureAwait(false);
            applied.Add(m.Name);
        }
        return applied;
    }

    [GeneratedRegex(@"^[A-Za-z0-9_.-]+\z", RegexOptions.ECMAScript)]
    private static partial Regex NamePattern();

    /// <summary>SQLite "no such table" or PostgreSQL SQLSTATE 42P01 (undefined_table).</summary>
    private static bool IsMissingTable(DbException e) =>
        e.SqlState == "42P01" || e.Message.Contains("no such table", StringComparison.Ordinal);

    /// <summary>
    /// The salt of a day, created on first use. A new salt takes the lock on
    /// the day-close marker that day close holds until it commits, then is
    /// inserted only for a day that is not closed, so a salt day close deleted
    /// cannot come back, also from another process. Null for a closed day.
    /// </summary>
    public async Task<byte[]?> SaltForAsync(string day, CancellationToken ct = default)
    {
        var select = $"SELECT salt FROM {_prefix}salt WHERE day = ?";
        var row = await _db.GetAsync(select, [day], ct).ConfigureAwait(false);
        if (row is null)
        {
            await _db.TxAsync(async tx =>
            {
                await tx.RunAsync($"INSERT INTO {_prefix}meta (name, value, updated_at) VALUES (?, '', ?) ON CONFLICT (name) DO NOTHING", [MetaDayCloseLast, _now()], ct).ConfigureAwait(false);
                await tx.RunAsync($"UPDATE {_prefix}meta SET value = value WHERE name = ?", [MetaDayCloseLast], ct).ConfigureAwait(false);
                await tx.RunAsync(
                    $"INSERT INTO {_prefix}salt (day, salt, created_at) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM {_prefix}meta WHERE name = ? AND value >= ?) ON CONFLICT (day) DO NOTHING",
                    [day, RandomNumberGenerator.GetBytes(32), _now(), MetaDayCloseLast, day],
                    ct).ConfigureAwait(false);
            }, ct).ConfigureAwait(false);
            row = await _db.GetAsync(select, [day], ct).ConfigureAwait(false);
        }
        return row is null ? null : (byte[])((byte[])row["salt"]!).Clone();
    }

    /// <summary>Stores one event.</summary>
    public Task InsertEventAsync(EventRow row, CancellationToken ct = default) =>
        _db.RunAsync(
            $"INSERT INTO {_prefix}events (ts, app, kind, name, props, visitor, referrer_host, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [row.Ts, row.App, row.Kind, row.Name, row.Props, row.Visitor, row.ReferrerHost, row.Country, row.Device],
            ct);

    private const string Dims = "kind, name, props, referrer_host, country, device";

    /// <summary>Daily rollup rows of one grouping with <c>fromDay &lt;= day &lt;= toDay</c>, in the order the database returns them.</summary>
    public async Task<List<RollupRead>> ReadRollupDayAsync(string app, string fromDay, string toDay, string grouping, CancellationToken ct = default) =>
        [.. (await _db.AllAsync(
            $"SELECT day, {Dims}, events, visitors FROM {_prefix}rollup_day WHERE app = ? AND grouping = ? AND day >= ? AND day <= ?",
            [app, grouping, fromDay, toDay],
            ct).ConfigureAwait(false)).Select(r => Read(r, Text(r, "day"), 0, r["visitors"] is null ? null : Num(r, "visitors")))];

    /// <summary>Hourly rollup rows with <c>fromMs &lt;= bucket &lt; toMs</c>, in the order the database returns them.</summary>
    public async Task<List<RollupRead>> ReadRollupHourAsync(string app, long fromMs, long toMs, CancellationToken ct = default) =>
        [.. (await _db.AllAsync(
            $"SELECT bucket, {Dims}, events FROM {_prefix}rollup_hour WHERE app = ? AND bucket >= ? AND bucket < ?",
            [app, fromMs, toMs],
            ct).ConfigureAwait(false)).Select(r => Read(r, string.Empty, Num(r, "bucket"), null))];

    /// <summary>Writes one access-log entry.</summary>
    public Task InsertAccessAsync(AccessRow row, CancellationToken ct = default) =>
        _db.RunAsync(
            $"INSERT INTO {_prefix}access_log (at, app, actor, action, question, outcome) VALUES (?, ?, ?, ?, ?, ?)",
            [row.At, row.App, row.Actor, row.Action, row.Question, row.Outcome],
            ct);

    /// <summary>
    /// Access-log entries of one app, newest first, at most <paramref name="limit"/>; with
    /// <paramref name="before"/> only those with a smaller id, with <paramref name="actor"/>
    /// and <paramref name="outcome"/> only those that match exactly.
    /// </summary>
    public async Task<List<AccessRead>> ReadAccessAsync(string app, int limit, long? before, string? actor, string? outcome, CancellationToken ct = default)
    {
        var where = new List<string> { "app = ?" };
        var args = new List<object?> { app };
        if (before is { } id)
        {
            where.Add("id < ?");
            args.Add(id);
        }
        if (actor is not null)
        {
            where.Add("actor = ?");
            args.Add(actor);
        }
        if (outcome is not null)
        {
            where.Add("outcome = ?");
            args.Add(outcome);
        }
        args.Add((long)limit);
        var rows = await _db.AllAsync(
            $"SELECT id, at, app, actor, action, question, outcome FROM {_prefix}access_log WHERE {string.Join(" AND ", where)} ORDER BY id DESC LIMIT ?",
            args,
            ct).ConfigureAwait(false);
        return [.. rows.Select(r => new AccessRead(Num(r, "id"), Num(r, "at"), Text(r, "actor"), Text(r, "action"), Text(r, "question"), Text(r, "outcome")))];
    }

    private static RollupRead Read(SqlRow r, string day, long bucket, long? visitors) =>
        new(day, bucket, Text(r, "kind"), Text(r, "name"), Text(r, "props"), Text(r, "referrer_host"), Text(r, "country"), Text(r, "device"), Num(r, "events"), visitors);

    private static string Text(SqlRow r, string column) =>
        System.Convert.ToString(r[column], System.Globalization.CultureInfo.InvariantCulture) ?? string.Empty;

    private static long Num(SqlRow r, string column) =>
        System.Convert.ToInt64(r[column], System.Globalization.CultureInfo.InvariantCulture);
}
