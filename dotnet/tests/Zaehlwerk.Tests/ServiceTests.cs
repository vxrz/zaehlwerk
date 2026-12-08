using System.Globalization;
using Xunit;

namespace Zaehlwerk.Tests;

public class ServiceTests
{
    private const long Noon = 1_796_130_000_000; // 2026-12-01T13:00:00Z

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static IEnumerable<object[]> Backends => TestDb.BackendData;

    private static ZaehlwerkOptions Options(TestDb db, string profile = "product", Action<ZaehlwerkOptions>? tweak = null)
    {
        var o = new ZaehlwerkOptions
        {
            Profile = profile,
            App = "steward",
            Database = db.Options,
            Now = () => Noon,
            // These tests read the connection themselves; a background catch-up would share it.
            Jobs = JobsMode.Manual,
            Identify = profile == "public-site" ? null : r => r as string,
        };
        tweak?.Invoke(o);
        return o;
    }

    private static RecordRequest Get(string route, string? userId = null, string? ua = "Mozilla/5.0 (X11; Linux x86_64)", string ip = "203.0.113.7", Action<Dictionary<string, string>>? headers = null)
    {
        var h = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (ua is not null)
        {
            h["User-Agent"] = ua;
        }
        h["Content-Type"] = "text/html";
        headers?.Invoke(h);
        return new RecordRequest
        {
            Method = "GET",
            Route = route,
            Status = 200,
            ContentType = "text/html; charset=utf-8",
            Headers = h,
            RemoteAddress = ip,
            Request = userId,
        };
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AViewIsStoredWithItsRouteTemplateAndNothingElse(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        await using var zw = ZaehlwerkService.Create(Options(db));
        var result = await zw.RecordAsync(Get("/processes/:id", "u-anna-3c1f"), Ct);
        Assert.Equal(new RecordResult(true), result);
        var rows = await db.AllAsync("SELECT * FROM zw_events");
        var row = Assert.Single(rows);
        Assert.Equal("view", row["kind"]);
        Assert.Equal("/processes/:id", row["name"]);
        Assert.Equal("steward", row["app"]);
        Assert.Equal("desktop", row["device"]);
        Assert.Equal(Noon - (Noon % 3_600_000), Convert.ToInt64(row["ts"], CultureInfo.InvariantCulture));
        Assert.Matches("^[0-9a-f]{32}$", (string)row["visitor"]!);
        Assert.Null(row["props"]);
    }

    [Fact]
    public async Task ASecondInstanceOnTheSameDatabaseSharesTheSalt()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var a = ZaehlwerkService.Create(Options(db));
        await a.RecordAsync(Get("/a", "u1"), Ct);
        await using var b = ZaehlwerkService.Create(Options(db));
        await b.RecordAsync(Get("/a", "u1"), Ct);
        var visitors = (await db.AllAsync("SELECT visitor FROM zw_events")).Select(r => r["visitor"]).Distinct().ToList();
        Assert.Single(visitors);
    }

    [Fact]
    public async Task ThePersonDiffersByDayAndByUser()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = Noon;
        await using var zw = ZaehlwerkService.Create(Options(db, tweak: o => o.Now = () => clock));
        await zw.RecordAsync(Get("/a", "u1"), Ct);
        await zw.RecordAsync(Get("/a", "u2"), Ct);
        clock += 86_400_000;
        await zw.RecordAsync(Get("/a", "u1"), Ct);
        var visitors = (await db.AllAsync("SELECT visitor FROM zw_events")).Select(r => r["visitor"]).Distinct().ToList();
        Assert.Equal(3, visitors.Count);
    }

    [Theory]
    [InlineData("POST", "/a", 200, "text/html", RecordSkip.NotAView)]
    [InlineData("GET", "/a", 404, "text/html", RecordSkip.NotAView)]
    [InlineData("GET", "/a", 200, "application/json", RecordSkip.NotAView)]
    [InlineData("GET", null, 200, "text/html", RecordSkip.NoRoute)]
    [InlineData("GET", "", 200, "text/html", RecordSkip.NoRoute)]
    [InlineData("GET", "/*", 200, "text/html", RecordSkip.CatchAll)]
    [InlineData("GET", "/admin/x", 200, "text/html", RecordSkip.Excluded)]
    public async Task ARequestThatIsNotAViewIsNotStored(string method, string? route, int status, string contentType, RecordSkip reason)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, tweak: o => o.Routes = new RoutesOptions { Exclude = ["/admin/*"] }));
        var request = Get("/x") with { Method = method, Route = route, Status = status, ContentType = contentType };
        Assert.Equal(new RecordResult(false, reason), await zw.RecordAsync(request, Ct));
        Assert.Empty(await db.AllAsync("SELECT id FROM zw_events"));
    }

    [Fact]
    public async Task PrefetchHeadAndBotsAreNotViews()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        Assert.Equal(RecordSkip.NotAView, (await zw.RecordAsync(Get("/a", "u", headers: h => h["Sec-Purpose"] = "prefetch;prerender"), Ct)).Reason);
        Assert.Equal(RecordSkip.NotAView, (await zw.RecordAsync(Get("/a", "u", headers: h => h["next-router-prefetch"] = "1"), Ct)).Reason);
        Assert.Equal(RecordSkip.Bot, (await zw.RecordAsync(Get("/a", "u", ua: "Googlebot/2.1"), Ct)).Reason);
        Assert.Empty(await db.AllAsync("SELECT id FROM zw_events"));
    }

    [Fact]
    public async Task ViewsAllCountsAnyGetAndARuleDecidesItself()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using (var all = ZaehlwerkService.Create(Options(db, tweak: o => o.Views = ViewsMode.All)))
        {
            Assert.True((await all.RecordAsync(Get("/a", "u") with { ContentType = "application/json" }, Ct)).Recorded);
        }
        await using (var rule = ZaehlwerkService.Create(Options(db, tweak: o => o.ViewsRule = r => r.Route == "/yes")))
        {
            Assert.True((await rule.RecordAsync(Get("/yes", "u"), Ct)).Recorded);
            Assert.False((await rule.RecordAsync(Get("/no", "u"), Ct)).Recorded);
        }
        await using var none = ZaehlwerkService.Create(Options(db, tweak: o => o.Views = ViewsMode.None));
        Assert.Equal(RecordSkip.NotAView, (await none.RecordAsync(Get("/a", "u"), Ct)).Reason);
        Assert.Equal(2, (await db.AllAsync("SELECT id FROM zw_events")).Count);
    }

    [Fact]
    public async Task ACatchAllAfterAPrefixIsStoredAsTheStar()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        await zw.RecordAsync(Get("/docs/:path(*)", "u"), Ct);
        Assert.Equal("/docs/*", (await db.AllAsync("SELECT name FROM zw_events")).Single()["name"]);
    }

    [Fact]
    public async Task TheRefererIsReducedToItsHostUnderAProfileThatKeepsIt()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, "public-site"));
        await zw.RecordAsync(Get("/a", headers: h => h["Referer"] = "https://News.Example:8443/story/42?utm=x#top"), Ct);
        var row = Assert.Single(await db.AllAsync("SELECT * FROM zw_events"));
        Assert.Equal("news.example", row["referrer_host"]);
    }

    [Fact]
    public async Task TrackFiltersPropsByTheAllowList()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, tweak: o => o.Props = new Dictionary<string, IReadOnlyList<string>> { ["report.exported"] = ["format", "pages"] }));
        using (zw.WithRequest(Get("/x", "u-anna")))
        {
            await zw.TrackAsync("report.exported", new Dictionary<string, object?> { ["format"] = "pdf", ["pages"] = 3, ["owner_note"] = "secret-note-1", ["__proto__"] = "x" }, ct: Ct);
            await zw.TrackAsync("report.opened", new Dictionary<string, object?> { ["format"] = "csv" }, ct: Ct);
        }
        var rows = await db.AllAsync("SELECT * FROM zw_events ORDER BY id");
        Assert.Equal("{\"format\":\"pdf\",\"pages\":3}", rows[0]["props"]);
        Assert.Equal("event", rows[0]["kind"]);
        Assert.Null(rows[1]["props"]);
        Assert.NotNull(rows[0]["visitor"]);
        Assert.Equal(rows[0]["visitor"], rows[1]["visitor"]);
    }

    [Fact]
    public async Task AnEventWithoutAPersonReadsNoRequest()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, tweak: o => o.EventsWithoutPerson = ["job.finished"]));
        await zw.TrackAsync("job.finished", null, Get("/x", "u-anna"), Ct);
        await zw.TrackAsync("job.other", null, Get("/x", "u-anna"), Ct);
        await zw.TrackAsync("job.nobody", ct: Ct);
        var rows = await db.AllAsync("SELECT name, visitor, device FROM zw_events ORDER BY id");
        Assert.Null(rows[0]["visitor"]);
        Assert.Equal("desktop", rows[0]["device"]);
        Assert.NotNull(rows[1]["visitor"]);
        Assert.Null(rows[2]["visitor"]);
    }

    [Fact]
    public async Task ATrackedNameMustNotBeEmpty()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        await Assert.ThrowsAsync<ArgumentException>(() => zw.TrackAsync(string.Empty, ct: Ct));
    }

    [Fact]
    public async Task AClosedDayIsNotRecorded()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        await zw.Ready;
        await db.ExecAsync("INSERT INTO zw_meta (name, value, updated_at) VALUES ('job/day_close/last', '2026-12-01', 1) ON CONFLICT (name) DO UPDATE SET value = '2026-12-01'");
        Assert.Equal(new RecordResult(false, RecordSkip.DayClosed), await zw.RecordAsync(Get("/a", "u"), Ct));
        await zw.TrackAsync("report.opened", null, Get("/x", "u"), Ct);
        Assert.Empty(await db.AllAsync("SELECT id FROM zw_events"));
        // An event with no person has no hash, so no day to be closed.
        await zw.TrackAsync("report.opened", ct: Ct);
        Assert.Single(await db.AllAsync("SELECT id FROM zw_events"));
    }

    [Fact]
    public async Task IpAndUserAgentIdentifyUnderAProfileWithoutUserIds()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, "public-site"));
        await zw.RecordAsync(Get("/a", ip: "203.0.113.7"), Ct);
        await zw.RecordAsync(Get("/a", ip: "203.0.113.7"), Ct);
        await zw.RecordAsync(Get("/a", ip: "203.0.113.8"), Ct);
        var visitors = (await db.AllAsync("SELECT visitor FROM zw_events ORDER BY id")).Select(r => r["visitor"]).ToList();
        Assert.Equal(visitors[0], visitors[1]);
        Assert.NotEqual(visitors[0], visitors[2]);
        // No address or agent anywhere in the database.
        foreach (var table in await db.TablesAsync())
        {
            var text = string.Join("\n", (await db.AllAsync($"SELECT * FROM {table}")).SelectMany(r => r.Values.Select(v => v?.ToString())));
            Assert.DoesNotContain("203.0.113", text, StringComparison.Ordinal);
            Assert.DoesNotContain("X11", text, StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task CountryIsStoredOnlyWhereTheProfileAllowsItAndTheHostLooksItUp()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, "public-site", o => o.Country = ip => ip == "203.0.113.7" ? "de" : "zz9"));
        await zw.RecordAsync(Get("/a", ip: "203.0.113.7"), Ct);
        await zw.RecordAsync(Get("/a", ip: "203.0.113.8"), Ct);
        var countries = (await db.AllAsync("SELECT country FROM zw_events ORDER BY id")).Select(r => r["country"]).ToList();
        Assert.Equal<object?>(["DE", null], countries);
    }

    [Fact]
    public async Task ForwardedForWithoutTrustWarnsOnceAndIsIgnored()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var warnings = new List<string>();
        await using var zw = ZaehlwerkService.Create(Options(db, "public-site", o => o.OnWarning = w => warnings.Add(w.Code)));
        await zw.RecordAsync(Get("/a", headers: h => h["X-Forwarded-For"] = "198.51.100.1"), Ct);
        await zw.RecordAsync(Get("/a", headers: h => h["X-Forwarded-For"] = "198.51.100.2"), Ct);
        Assert.Equal(["forwarded_for_ignored"], warnings);
        var visitors = (await db.AllAsync("SELECT visitor FROM zw_events")).Select(r => r["visitor"]).Distinct().ToList();
        Assert.Single(visitors);
    }

    [Fact]
    public async Task ATrustedProxyHopChoosesTheClient()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, "public-site", o => o.TrustProxy = TrustProxyOptions.FromHops(1)));
        await zw.RecordAsync(Get("/a", ip: "10.0.0.1", headers: h => h["X-Forwarded-For"] = "198.51.100.1"), Ct);
        await zw.RecordAsync(Get("/a", ip: "10.0.0.2", headers: h => h["X-Forwarded-For"] = "198.51.100.1"), Ct);
        await zw.RecordAsync(Get("/a", ip: "10.0.0.1", headers: h => h["X-Forwarded-For"] = "198.51.100.2"), Ct);
        var visitors = (await db.AllAsync("SELECT visitor FROM zw_events ORDER BY id")).Select(r => r["visitor"]).ToList();
        Assert.Equal(visitors[0], visitors[1]);
        Assert.NotEqual(visitors[0], visitors[2]);
    }

    [Fact]
    public async Task TheTablePrefixIsUsed()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, tweak: o => o.TablePrefix = "host_"));
        await zw.RecordAsync(Get("/a", "u"), Ct);
        Assert.Single(await db.AllAsync("SELECT id FROM host_events"));
        Assert.DoesNotContain("zw_events", await db.TablesAsync());
    }

    [Fact]
    public async Task ABadConfigurationIsRefusedNamingTheSetting()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        Assert.Equal("k", Assert.Throws<ZaehlwerkConfigException>(() => ZaehlwerkService.Create(Options(db, "workforce", o => o.K = 3))).Setting);
        Assert.Equal("database", Assert.Throws<ZaehlwerkConfigException>(() => ZaehlwerkService.Create(Options(db, tweak: o => o.Database = null))).Setting);
        Assert.Equal("tablePrefix", Assert.Throws<ZaehlwerkConfigException>(() => ZaehlwerkService.Create(Options(db, tweak: o => o.TablePrefix = "Bad-"))).Setting);
    }

    [Fact]
    public async Task AClosedServiceRefusesWork()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var zw = ZaehlwerkService.Create(Options(db));
        await zw.DisposeAsync();
        await Assert.ThrowsAsync<ObjectDisposedException>(() => zw.RecordAsync(Get("/a", "u"), Ct));
        // The host's connection stays open.
        Assert.Equal(System.Data.ConnectionState.Open, db.Connection.State);
    }

    [Fact]
    public async Task DisposeWaitsForACallThatIsRunning()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        using var started = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        var zw = ZaehlwerkService.Create(Options(db, tweak: o => o.Identify = r =>
        {
            started.Set();
            release.Wait(TestContext.Current.CancellationToken);
            return r as string;
        }));
        var call = Task.Run(() => zw.RecordAsync(Get("/a", "u"), Ct), Ct);
        Assert.True(started.Wait(TimeSpan.FromSeconds(10), Ct));
        var dispose = zw.DisposeAsync().AsTask();
        await Task.Delay(50, Ct);
        Assert.False(dispose.IsCompleted);
        await Assert.ThrowsAsync<ObjectDisposedException>(() => zw.RecordAsync(Get("/b", "u"), Ct));
        release.Set();
        Assert.True((await call).Recorded);
        await dispose;
        Assert.Single(await db.AllAsync("SELECT id FROM zw_events"));
    }

    [Fact]
    public async Task AFailedMigrationSurfacesThroughReadyAndEveryCall()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await db.ExecAsync("CREATE TABLE zw_events (x INTEGER)");
        await using var zw = ZaehlwerkService.Create(Options(db));
        await Assert.ThrowsAnyAsync<Exception>(() => zw.Ready);
        await Assert.ThrowsAnyAsync<Exception>(() => zw.RecordAsync(Get("/a", "u"), Ct));
    }
}
