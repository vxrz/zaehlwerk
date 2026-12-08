using System.Globalization;
using System.Text.Json;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

public class JobsTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static IEnumerable<object[]> Backends => TestDb.BackendData;

    private static long T(string iso) => DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal).ToUnixTimeMilliseconds();

    private sealed class Clock(string start)
    {
        public long Ms { get; set; } = T(start);
    }

    private static ZaehlwerkOptions Options(TestDb db, Clock clock, string profile = "product", JobsMode jobs = JobsMode.Manual, List<ZaehlwerkWarning>? warnings = null, Action<ZaehlwerkOptions>? tweak = null)
    {
        var o = new ZaehlwerkOptions
        {
            Profile = profile,
            App = "steward",
            Database = db.Options,
            Jobs = jobs,
            Now = () => clock.Ms,
            Identify = r => r as string,
            OnWarning = w =>
            {
                if (warnings is not null)
                {
                    lock (warnings)
                    {
                        warnings.Add(w);
                    }
                }
            },
        };
        tweak?.Invoke(o);
        return o;
    }

    private static RecordRequest View(string route, string user, string ip = "198.51.100.7") => new()
    {
        Method = "GET",
        Route = route,
        Status = 200,
        ContentType = "text/html",
        Headers = new Dictionary<string, string> { ["User-Agent"] = "Mozilla/5.0 (X11; Linux x86_64) ZwTest/1.0" },
        RemoteAddress = ip,
        Request = user,
    };

    private static RequestContext Person(string user) => new()
    {
        Headers = new Dictionary<string, string> { ["User-Agent"] = "Mozilla/5.0 (X11; Linux x86_64) ZwTest/1.0" },
        RemoteAddress = "198.51.100.7",
        Request = user,
    };

    private static async Task<List<Dictionary<string, object?>>> Leases(TestDb db) =>
        await db.AllAsync("SELECT name, value, expires_at FROM zw_meta WHERE name LIKE 'lease/%' ORDER BY name");

    // ---- jobs end to end -------------------------------------------------

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task RunJobsRollsUpClosesTheDayAndReleasesItsLeases(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:05:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await zw.RecordAsync(View("/processes/:id", "u1"), Ct);
        await zw.RecordAsync(View("/processes/:id", "u2"), Ct);
        await zw.IdleAsync();

        var report = await zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct);

        Assert.True(report.Rollup.Ran);
        Assert.Equal(new RollupReport(false, 1, T("2026-12-01T09:00:00Z"), T("2026-12-01T23:00:00Z")), report.Rollup.Report);
        Assert.Equal(new DayCloseReport(1, "2026-12-01", "2026-12-01"), report.DayClose.Report);
        Assert.True(report.Retention.Ran);
        var hours = await db.AllAsync("SELECT bucket, events FROM zw_rollup_hour");
        Assert.Equal(2, Convert.ToInt32(Assert.Single(hours)["events"], CultureInfo.InvariantCulture));
        var cell = Assert.Single(await db.AllAsync("SELECT events, visitors FROM zw_rollup_day WHERE grouping = 'name' AND name = '/processes/:id'"));
        Assert.Equal((2, 2), (Convert.ToInt32(cell["events"], CultureInfo.InvariantCulture), Convert.ToInt32(cell["visitors"], CultureInfo.InvariantCulture)));
        Assert.Empty(await db.AllAsync("SELECT day FROM zw_salt"));
        Assert.Equal(2, (await db.AllAsync("SELECT 1 FROM zw_events")).Count);
        Assert.Equal(["lease/day_close", "lease/retention", "lease/rollup"], (await Leases(db)).Select(l => (string)l["name"]!));
        Assert.All(await Leases(db), l => Assert.Null(l["expires_at"]));

        var before = (await db.AllAsync("SELECT * FROM zw_rollup_day")).Count;
        var again = await zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct);
        Assert.Equal(new DayCloseReport(0, null, null), again.DayClose.Report);
        Assert.Equal(before, (await db.AllAsync("SELECT * FROM zw_rollup_day")).Count);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task ALeaseAnotherProcessHoldsKeepsThatJobFromRunning(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:05:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await zw.Ready;
        var now = T("2026-12-02T00:10:00Z");
        await db.ExecAsync($"INSERT INTO zw_meta (name, value, expires_at, updated_at) VALUES ('lease/day_close', 'other', {now + 60_000}, {now})");
        await db.ExecAsync($"INSERT INTO zw_meta (name, value, expires_at, updated_at) VALUES ('lease/retention', 'gone', {now}, {now - 700_000})");

        var report = await zw.RunJobsAsync(now, Ct);

        Assert.True(report.Rollup.Ran);
        Assert.False(report.DayClose.Ran);
        Assert.Null(report.DayClose.Report);
        // A lease that expired at or before now is taken over, and released after.
        Assert.True(report.Retention.Ran);
        var leases = (await Leases(db)).ToDictionary(l => (string)l["name"]!);
        Assert.Equal("other", leases["lease/day_close"]["value"]);
        Assert.NotNull(leases["lease/day_close"]["expires_at"]);
        Assert.Null(leases["lease/retention"]["expires_at"]);
    }

    private static async Task BreakDayCloseAsync(ZaehlwerkService zw, TestDb db)
    {
        await zw.RecordAsync(View("/audit", "u1"), Ct);
        // The connection is shared: let the overdue check of that request end first.
        await zw.IdleAsync();
        await db.ExecAsync("UPDATE zw_events SET props = 'not json'");
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AFailingJobReleasesItsLeaseTheOthersRunAndTheErrorIsThrown(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:05:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await BreakDayCloseAsync(zw, db);

        await Assert.ThrowsAnyAsync<JsonException>(() => zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct));

        Assert.All(await Leases(db), l => Assert.Null(l["expires_at"]));
        // Retention still ran after day close failed.
        Assert.Contains(await Leases(db), l => (string)l["name"]! == "lease/retention");
        // The day's rows, salt deletion and marker move are one transaction.
        Assert.Single(await db.AllAsync("SELECT day FROM zw_salt"));
        Assert.Empty(await db.AllAsync("SELECT day FROM zw_rollup_day"));
        Assert.Equal(string.Empty, (await db.AllAsync("SELECT value FROM zw_meta WHERE name = 'job/day_close/last'")).Single()["value"]);
    }

    private static async Task BlockReleaseAsync(TestDb db)
    {
        if (db.Dialect == SqlDialect.Sqlite)
        {
            await db.ExecAsync("CREATE TRIGGER zw_block_release BEFORE UPDATE ON zw_meta WHEN NEW.expires_at IS NULL AND OLD.name LIKE 'lease/%' BEGIN SELECT RAISE(ABORT, 'release blocked'); END");
            return;
        }
        await db.ExecAsync("CREATE FUNCTION zw_block() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'release blocked'; END $$ LANGUAGE plpgsql");
        await db.ExecAsync("CREATE TRIGGER zw_block_release BEFORE UPDATE ON zw_meta FOR EACH ROW WHEN (NEW.expires_at IS NULL AND OLD.name LIKE 'lease/%') EXECUTE FUNCTION zw_block()");
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AFailedReleaseHidesNeitherTheJobsErrorNorItsResult(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:05:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await zw.Ready;
        await BlockReleaseAsync(db);

        // No error: the report comes back although no lease could be released.
        var report = await zw.RunJobsAsync(T("2026-12-01T10:00:00Z"), Ct);
        Assert.True(report.Rollup.Ran);
        Assert.All(await Leases(db), l => Assert.NotNull(l["expires_at"]));

        // An error: it is the job's own, not the release failure.
        await BreakDayCloseAsync(zw, db);
        await db.ExecAsync("DELETE FROM zw_meta WHERE name LIKE 'lease/%'");
        var e = await Assert.ThrowsAnyAsync<Exception>(() => zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct));
        Assert.IsAssignableFrom<JsonException>(e);
    }

    // ---- day close -------------------------------------------------------

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task DayCloseDeletesTheDaysSaltAndRawRowsWithItsRollupsUnderWorkforce(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:00:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock, "workforce", tweak: o => o.EventsWithoutPerson = ["webhook.received"]));
        foreach (var u in new[] { "u1", "u2", "u3" })
        {
            await zw.RecordAsync(View("/audit/logs/:id", u), Ct);
        }
        await zw.TrackAsync("webhook.received", request: Person("u1"), ct: Ct);
        await zw.TrackAsync("webhook.received", ct: Ct);
        clock.Ms = T("2026-12-02T08:00:00Z");
        await zw.RecordAsync(View("/audit/logs/:id", "u1"), Ct);
        await zw.IdleAsync();

        await zw.RunJobsAsync(ct: Ct);

        // Day 1 is gone, day 2 is untouched.
        Assert.Equal(["2026-12-02"], (await db.AllAsync("SELECT day FROM zw_salt")).Select(r => (string)r["day"]!));
        Assert.Single(await db.AllAsync("SELECT 1 FROM zw_events"));
        var rows = await db.AllAsync("SELECT grouping, kind, name, events, visitors FROM zw_rollup_day WHERE day = '2026-12-01'");
        Assert.Empty(await db.AllAsync("SELECT 1 FROM zw_rollup_day WHERE day = '2026-12-02'"));
        long Cell(string grouping, string kind, string name, string column) =>
            Convert.ToInt64(rows.Single(r => (string)r["grouping"]! == grouping && (string)r["kind"]! == kind && (string)r["name"]! == name)[column], CultureInfo.InvariantCulture);
        // A module cell is views only, with the module in `name`; depth 1 is /audit.
        Assert.Equal((3, 3), (Cell("kind,module.1", "view", "/audit", "events"), Cell("kind,module.1", "view", "/audit", "visitors")));
        // Events without a person are counted, with no visitor behind them.
        Assert.Equal((2, 0), (Cell("kind,name", "event", "webhook.received", "events"), Cell("kind,name", "event", "webhook.received", "visitors")));
        var groupings = rows.Select(r => (string)r["grouping"]!).Distinct().ToList();
        Assert.DoesNotContain("module.1", groupings);
        Assert.DoesNotContain(groupings, g => g.Contains("module.1", StringComparison.Ordinal) && g.Split(',').Contains("name"));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task ADeeperModuleDepthGroupsByMoreSegments(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:00:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o => o.Modules = new ModulesOptions { Depth = 2 }));
        await zw.RecordAsync(View("/audit/logs/:id", "u1"), Ct);
        await zw.RecordAsync(View("/audit/:id", "u2"), Ct);
        await zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct);
        await zw.IdleAsync();

        var modules = (await db.AllAsync("SELECT name, events FROM zw_rollup_day WHERE grouping = 'kind,module.2'")).Select(r => (string)r["name"]!).Order(StringComparer.Ordinal);
        Assert.Equal(["/audit", "/audit/logs"], modules);
        Assert.Empty(await db.AllAsync("SELECT 1 FROM zw_rollup_day WHERE grouping LIKE '%module.1%'"));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task APurgeOfHashesKeepsTheRowsAndClearsOnlyTheVisitor(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var store = new Store(new SqlExecutor(db.Connection, db.Dialect));
        await store.MigrateAsync(Ct);
        await InsertEventAsync(db, T("2026-12-01T09:00:00Z"), "/a", "v1");
        await InsertEventAsync(db, T("2026-12-02T09:00:00Z"), "/a", "v2");

        var rows = await store.Jobs.CloseDayAsync("2026-12-01", Store.MetaDayCloseLast, g => [.. g.Select(x => new DayRollupRow(x.App, "name", x.Kind, x.Name, string.Empty, string.Empty, string.Empty, string.Empty, x.Events, 1))], DayPurge.Hashes, T("2026-12-02T00:10:00Z"), Ct);

        Assert.Equal(1, rows);
        var left = await db.AllAsync("SELECT ts, visitor FROM zw_events ORDER BY ts");
        Assert.Equal([null, "v2"], left.Select(r => r["visitor"]));
        // A second claim of the same day does nothing.
        Assert.Null(await store.Jobs.CloseDayAsync("2026-12-01", Store.MetaDayCloseLast, _ => throw new InvalidOperationException("built"), DayPurge.Events, T("2026-12-02T00:11:00Z"), Ct));
        Assert.Equal(2, (await db.AllAsync("SELECT 1 FROM zw_events")).Count);
    }

    private static Task InsertEventAsync(TestDb db, long ts, string name, string? visitor) =>
        db.ExecAsync($"INSERT INTO zw_events (ts, app, kind, name, props, visitor, device) VALUES ({ts.ToString(CultureInfo.InvariantCulture)}, 'steward', 'view', '{name}', NULL, {(visitor is null ? "NULL" : $"'{visitor}'")}, 'desktop')");

    // ---- retention -------------------------------------------------------

    private static async Task<(Store Store, Profile Profile)> OpenStoreAsync(TestDb db)
    {
        var store = new Store(new SqlExecutor(db.Connection, db.Dialect));
        await store.MigrateAsync(Ct);
        return (store, ProfileCatalog.Load().Get("product"));
    }

    private static Task SetMetaAsync(TestDb db, string name, string value) =>
        db.ExecAsync($"INSERT INTO zw_meta (name, value, updated_at) VALUES ('{name}', '{value}', 0) ON CONFLICT (name) DO UPDATE SET value = excluded.value");

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task RetentionKeepsRawEventsWhileAMarkerIsMissingOrEmpty(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (store, profile) = await OpenStoreAsync(db);
        var now = T("2026-12-20T00:00:00Z");
        await InsertEventAsync(db, T("2026-01-01T00:00:00Z"), "/old", null);
        async Task<int> Run() => (await RetentionJob.RunAsync(store.Jobs, profile, now, new RetentionOptions(), null, Ct)).Events;

        // Neither marker exists, then the rollup marker only, then an empty day close marker.
        Assert.Equal(0, await Run());
        await SetMetaAsync(db, JobKeys.MetaRollupHourLast, T("2026-12-19T00:00:00Z").ToString(CultureInfo.InvariantCulture));
        Assert.Equal(0, await Run());
        await SetMetaAsync(db, JobKeys.MetaDayCloseLast, string.Empty);
        Assert.Equal(0, await Run());
        Assert.Single(await db.AllAsync("SELECT 1 FROM zw_events"));

        // Both markers set: the old event goes.
        await SetMetaAsync(db, JobKeys.MetaDayCloseLast, "2026-12-18");
        Assert.Equal(1, await Run());
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task RetentionKeepsEventsThatAreNotRolledUpOrClosedYet(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (store, profile) = await OpenStoreAsync(db);
        var now = T("2026-12-20T00:00:00Z");
        await InsertEventAsync(db, T("2026-10-01T10:30:00Z"), "/a", null);
        await InsertEventAsync(db, T("2026-10-02T10:30:00Z"), "/b", null);
        await InsertEventAsync(db, T("2026-10-03T10:30:00Z"), "/c", null);
        // Rolled up through 2026-10-02T10:00, closed through 2026-10-01: only /a is both.
        await SetMetaAsync(db, JobKeys.MetaRollupHourLast, T("2026-10-02T10:00:00Z").ToString(CultureInfo.InvariantCulture));
        await SetMetaAsync(db, JobKeys.MetaDayCloseLast, "2026-10-01");

        var report = await RetentionJob.RunAsync(store.Jobs, profile, now, new RetentionOptions(), null, Ct);

        Assert.Equal(1, report.Events);
        Assert.Equal(["/b", "/c"], (await db.AllAsync("SELECT name FROM zw_events ORDER BY ts")).Select(r => (string)r["name"]!));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task RetentionDeletesRollupsOlderThanTheirMonths(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (store, profile) = await OpenStoreAsync(db);
        await db.ExecAsync($"INSERT INTO zw_rollup_hour (bucket, app, events) VALUES ({T("2025-11-30T23:00:00Z")}, 'steward', 1), ({T("2025-12-01T00:00:00Z")}, 'steward', 1)");
        await db.ExecAsync("INSERT INTO zw_rollup_day (day, app, events) VALUES ('2024-11-30', 'steward', 1), ('2024-12-01', 'steward', 1)");

        // The overrides shorten product's 13 and 25 months to 12 and 24: the cutoffs are 2025-12-01 and 2024-12-01.
        var report = await RetentionJob.RunAsync(store.Jobs, profile, T("2026-12-01T00:00:00Z"), new RetentionOptions { RollupHourMonths = 12, RollupDayMonths = 24 }, null, Ct);

        Assert.Equal((1, 1), (report.RollupHour, report.RollupDay));
        Assert.Equal(["2024-12-01"], (await db.AllAsync("SELECT day FROM zw_rollup_day")).Select(r => (string)r["day"]!));
    }

    [Fact]
    public void MonthsAreSubtractedInCalendarTermsAndClamped()
    {
        Assert.Equal(T("2026-02-28T12:30:00.123Z"), RetentionJob.SubtractMonths(T("2026-03-31T12:30:00.123Z"), 1));
        Assert.Equal(T("2024-02-29T00:00:00Z"), RetentionJob.SubtractMonths(T("2024-03-31T00:00:00Z"), 1));
        Assert.Equal(T("2025-12-15T00:00:00Z"), RetentionJob.SubtractMonths(T("2026-12-15T00:00:00Z"), 12));
        Assert.Equal(T("2025-12-31T23:59:59Z"), RetentionJob.SubtractMonths(T("2026-01-31T23:59:59Z"), 1));
        Assert.Equal(T("2026-01-10T00:00:00Z"), RetentionJob.SubtractMonths(T("2026-01-10T00:00:00Z"), 0));
    }

    // ---- grouping helpers ------------------------------------------------

    [Fact]
    public void GroupingsAreEverySubsetOfUpToFourMembersInByteOrder()
    {
        Assert.Equal(1 + 5 + 10 + 10 + 5, DayCloseJob.Groupings(["name", "kind", "device", "country", "prop.é"]).Count);
        var g = DayCloseJob.Groupings(["name", "kind", "kind"]);
        Assert.Equal(["", "kind", "kind,name", "name"], g.Select(m => string.Join(',', m)).Order(StringComparer.Ordinal));
        // UTF-8 byte order, not UTF-16: U+FF5E (EF BD 9E) sorts before U+1F600 (F0 9F 98 80).
        Assert.Equal(["\uFF5E", "\U0001F600"], DayCloseJob.Groupings(["\U0001F600", "\uFF5E"])[2]);
    }

    [Theory]
    [InlineData("/audit/logs/:id", 1, "/audit")]
    [InlineData("/audit/logs/:id", 2, "/audit/logs")]
    [InlineData("/audit/logs/:id", 8, "/audit/logs")]
    [InlineData("/:id/x", 2, "/")]
    [InlineData("/", 1, "/")]
    [InlineData("/files/*", 3, "/files")]
    [InlineData("settings/users", 2, "/settings/users")]
    public void AModuleIsTheLeadingStaticSegments(string route, int depth, string module) =>
        Assert.Equal(module, DayCloseJob.ModuleOf(route, depth));

    // ---- overdue check ---------------------------------------------------

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task StatusIsNotOverdueOnAFreshInstallAndOverdueOnceADayWaits(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-02T09:00:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        Assert.Equal(new JobStatus(null, false), await zw.StatusAsync(Ct));

        await InsertEventAsync(db, T("2026-12-01T20:00:00Z"), "/a", null);
        Assert.Equal(new JobStatus(null, true), await zw.StatusAsync(Ct));

        clock.Ms = T("2026-12-02T01:59:00Z");
        Assert.Equal(new JobStatus(null, false), await zw.StatusAsync(Ct));
        clock.Ms = T("2026-12-02T02:00:00Z");
        Assert.Equal(new JobStatus(null, true), await zw.StatusAsync(Ct));

        await zw.RunJobsAsync(ct: Ct);
        Assert.Equal(new JobStatus("2026-12-01", false), await zw.StatusAsync(Ct));
        clock.Ms = T("2026-12-03T02:00:00Z");
        Assert.Equal(new JobStatus("2026-12-01", true), await zw.StatusAsync(Ct));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task ARequestThatFindsDayCloseOverdueWarnsOncePerDayAndClosesTheDay(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var warnings = new List<ZaehlwerkWarning>();
        var clock = new Clock("2026-12-01T13:00:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock, "workforce", warnings: warnings));
        await zw.RecordAsync(View("/audit", "u1"), Ct);
        await zw.IdleAsync();
        Assert.Empty(warnings);

        clock.Ms = T("2026-12-02T03:00:00Z");
        await zw.RecordAsync(View("/processes", "u2"), Ct);
        await zw.IdleAsync();

        var warning = Assert.Single(warnings);
        Assert.Equal("day_close_overdue", warning.Code);
        Assert.Null(warning.LastDayClose);
        Assert.Contains("overdue", warning.Message, StringComparison.Ordinal);
        Assert.Equal(new JobStatus("2026-12-01", false), await zw.StatusAsync(Ct));
        Assert.Equal(["2026-12-02"], (await db.AllAsync("SELECT day FROM zw_salt")).Select(r => (string)r["day"]!));
        Assert.Equal(["/processes"], (await db.AllAsync("SELECT name FROM zw_events")).Select(r => (string)r["name"]!));

        // Within the same minute nothing is checked again; a day later it is, and warns again.
        clock.Ms += 30_000;
        await zw.RecordAsync(View("/processes", "u3"), Ct);
        await zw.IdleAsync();
        Assert.Single(warnings);
        clock.Ms = T("2026-12-03T04:00:00Z");
        await zw.TrackAsync("report.exported", request: Person("u2"), ct: Ct);
        await zw.IdleAsync();
        Assert.Equal(2, warnings.Count);
        Assert.Equal("2026-12-01", warnings[1].LastDayClose);
        Assert.Equal(new JobStatus("2026-12-02", false), await zw.StatusAsync(Ct));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task ABackgroundJobThatFailsIsReportedAsAWarning(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var warnings = new List<ZaehlwerkWarning>();
        var clock = new Clock("2026-12-01T13:00:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock, warnings: warnings));
        await BreakDayCloseAsync(zw, db);
        clock.Ms = T("2026-12-02T03:00:00Z");
        await zw.RecordAsync(View("/audit", "u2"), Ct);
        await zw.IdleAsync();

        Assert.Equal(["day_close_overdue", "job_failed"], warnings.Select(w => w.Code).Order(StringComparer.Ordinal));
        Assert.IsAssignableFrom<JsonException>(warnings.Single(w => w.Code == "job_failed").Error);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AWarningWithoutAHandlerGoesToStandardError(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T13:00:00Z");
        var captured = new StringWriter();
        var original = Console.Error;
        Console.SetError(captured);
        try
        {
            await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o => o.OnWarning = null));
            await zw.RecordAsync(View("/audit", "u1"), Ct);
            clock.Ms = T("2026-12-02T03:00:00Z");
            await zw.RecordAsync(View("/audit", "u2"), Ct);
            await zw.IdleAsync();
        }
        finally
        {
            Console.SetError(original);
        }
        Assert.Contains("day close is overdue", captured.ToString(), StringComparison.Ordinal);
    }

    // ---- scheduler -------------------------------------------------------

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task TheAutoSchedulerCatchesUpAtStartAndAManualOneDoesNot(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T13:00:00Z");
        await using (var first = ZaehlwerkService.Create(Options(db, clock)))
        {
            await first.RecordAsync(View("/audit", "u1"), Ct);
        }
        clock.Ms = T("2026-12-03T00:30:00Z");
        await using (var manual = ZaehlwerkService.Create(Options(db, clock)))
        {
            await manual.Ready;
            await manual.IdleAsync();
            Assert.Single(await db.AllAsync("SELECT day FROM zw_salt"));
        }
        await using var auto = ZaehlwerkService.Create(Options(db, clock, jobs: JobsMode.Auto));
        await auto.Ready;
        await auto.IdleAsync();
        Assert.Empty(await db.AllAsync("SELECT day FROM zw_salt"));
        Assert.Equal(new JobStatus("2026-12-02", false), await auto.StatusAsync(Ct));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task DisposeStopsTheSchedulerAndLeavesTheHostsConnectionFree(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-02T00:30:00Z");
        var zw = ZaehlwerkService.Create(Options(db, clock, jobs: JobsMode.Auto));
        await zw.Ready;
        await zw.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(10), Ct);
        // Nothing of the service still uses the connection.
        Assert.NotEmpty(await db.AllAsync("SELECT name FROM zw_meta"));
        await Assert.ThrowsAsync<ObjectDisposedException>(() => zw.RunJobsAsync(ct: Ct));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task DisposeTwiceIsHarmless(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var zw = ZaehlwerkService.Create(Options(db, new Clock("2026-12-02T00:30:00Z"), jobs: JobsMode.Auto));
        await zw.Ready;
        await zw.DisposeAsync();
        await zw.DisposeAsync();
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task PropKeysAreWrittenInUtf16OrderInBothRollups(string backend)
    {
        // The surrogates of U+1F600 (D83D) sort before U+E000 in UTF-16, but after it in UTF-8.
        const string bmp = "\uE000";
        const string astral = "\U0001F600";
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:05:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o => o.Props = new Dictionary<string, IReadOnlyList<string>> { ["e"] = [astral, bmp] }));
        await zw.TrackAsync("e", new Dictionary<string, object?> { [astral] = "a", [bmp] = "b" }, Person("u1"), Ct);
        await zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct);
        await zw.IdleAsync();

        var want = $"{{\"{astral}\":\"a\",\"{bmp}\":\"b\"}}";
        Assert.Equal(want, (string)Assert.Single(await db.AllAsync("SELECT props FROM zw_rollup_hour"))["props"]!);
        var days = await db.AllAsync("SELECT grouping, props FROM zw_rollup_day WHERE props <> ''");
        // The grouping lists its members in byte order, the props JSON in UTF-16 order.
        Assert.Contains(days, r => (string)r["props"]! == want && (string)r["grouping"]! == $"prop.{bmp},prop.{astral}");
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task IntegerLikePropKeysStayInUtf16OrderInBothRollups(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock("2026-12-01T09:05:00Z");
        await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o => o.Props = new Dictionary<string, IReadOnlyList<string>> { ["e"] = ["b", "9", "10"] }));
        await zw.TrackAsync("e", new Dictionary<string, object?> { ["b"] = "x", ["9"] = "y", ["10"] = "z" }, Person("u1"), Ct);
        await zw.RunJobsAsync(T("2026-12-02T00:10:00Z"), Ct);
        await zw.IdleAsync();

        const string want = "{\"10\":\"z\",\"9\":\"y\",\"b\":\"x\"}";
        Assert.Equal(want, (string)Assert.Single(await db.AllAsync("SELECT props FROM zw_rollup_hour"))["props"]!);
        var days = await db.AllAsync("SELECT grouping, props FROM zw_rollup_day WHERE props <> ''");
        Assert.Contains(days, r => (string)r["props"]! == want);
    }
}
