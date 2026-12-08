using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using Zaehlwerk.Tests;

namespace Zaehlwerk.AspNetCore.Tests;

public class MiddlewareTests
{
    public static IEnumerable<object[]> Backends => TestDb.BackendData;

    private static ZaehlwerkOptions Options(TestDb db, Action<ZaehlwerkOptions>? configure = null)
    {
        var options = new ZaehlwerkOptions
        {
            Profile = "product",
            App = "shop",
            Database = db.Options,
            Jobs = JobsMode.Manual,
            Collector = new CollectorOptions { Routes = ["/", "/orders/:id"] },
            Authorize = (request, _) => ValueTask.FromResult(request is HttpContext c && c.Request.Headers["X-Admin"] == "yes"),
            OnWarning = _ => { },
        };
        configure?.Invoke(options);
        return options;
    }

    private static void Endpoints(WebApplication app, ZaehlwerkService zw)
    {
        app.MapGet("/", () => Results.Content("<p>home</p>", "text/html"));
        app.MapGet("/orders/{id:int}", (int id) => Results.Content($"<p>order {id}</p>", "text/html"));
        app.MapGet("/files/{**rest}", (string rest) => Results.Content(rest, "text/html"));
        app.MapGet("/data", () => Results.Json(new { ok = true }));
        app.MapGet("/boom", () => Results.StatusCode(500));
        app.MapGet("/track", async () =>
        {
            await zw.TrackAsync("order.placed");
            return Results.Content("tracked", "text/plain");
        });
        // Whatever the router leaves to the app: shows the path the app saw.
        app.MapFallback(ctx => ctx.Response.WriteAsync($"app saw {ctx.Request.Path}"));
    }

    private static async Task<(KestrelHost Host, ZaehlwerkService Zw)> StartAsync(TestDb db, Action<ZaehlwerkOptions>? configure = null)
    {
        var zw = ZaehlwerkService.Create(Options(db, configure));
        var host = await KestrelHost.StartAsync(_ => { }, app =>
        {
            app.UseZaehlwerk(zw);
            Endpoints(app, zw);
        });
        return (host, zw);
    }

    /// <summary>The stored events once every request is finished: recording runs after the response, so the host stops first.</summary>
    private static async Task<List<Dictionary<string, object?>>> EventsAsync(KestrelHost host, TestDb db, ZaehlwerkService zw)
    {
        await host.StopAsync();
        await zw.Ready;
        await zw.IdleAsync();
        return await db.AllAsync("SELECT * FROM zw_events ORDER BY id");
    }

    // ---- recording ---------------------------------------------------------------------

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AViewIsRecordedWithTheRouteTemplateNotThePath(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        Assert.Equal(200, (await host.GetAsync("/orders/4711", "User-Agent: Mozilla/5.0 (X11; Linux x86_64)")).Status);
        Assert.Equal(200, (await host.GetAsync("/files/a/b/c.txt", "User-Agent: Mozilla/5.0")).Status);
        Assert.Equal(200, (await host.GetAsync("/", "User-Agent: Mozilla/5.0")).Status);

        var rows = await EventsAsync(host, db, zw);
        // Recording runs after each response, so the order of the rows is not the order of the requests.
        Assert.Equal(["/", "/files/*", "/orders/:id"], rows.Select(r => (string)r["name"]!).Order(StringComparer.Ordinal));
        Assert.DoesNotContain(rows, r => ((string)r["name"]!).Contains("4711", StringComparison.Ordinal));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task NoViewIsRecordedForAnUnmatchedRouteAJsonAnswerOrAnError(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        // The fallback endpoint has no route pattern of its own worth recording: it answers 200 text/plain.
        Assert.Equal(200, (await host.GetAsync("/nowhere")).Status);
        Assert.Equal(200, (await host.GetAsync("/data")).Status);
        Assert.Equal(500, (await host.GetAsync("/boom")).Status);

        Assert.Empty(await EventsAsync(host, db, zw));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task TrackFindsTheRequestOfTheEndpoint(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        object? seen = null;
        var (host, zw) = await StartAsync(db, o => o.Identify = request =>
        {
            seen = request;
            return "u-1";
        });
        await using var _ = host;
        await using var __ = zw;

        var answer = await host.GetAsync("/track", "User-Agent: Mozilla/5.0");
        Assert.Equal("tracked", answer.Body);

        var row = Assert.Single(await EventsAsync(host, db, zw));
        Assert.Equal("order.placed", row["name"]);
        Assert.NotNull(row["visitor"]);
        Assert.IsAssignableFrom<HttpContext>(seen);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AFailedRecordWarnsAndTheAnswerIsStillSent(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var warnings = new List<ZaehlwerkWarning>();
        var (host, zw) = await StartAsync(db, o =>
        {
            o.Views = null;
            o.ViewsRule = _ => throw new InvalidOperationException("rule failed");
            o.OnWarning = warnings.Add;
        });
        await using var _ = host;
        await using var __ = zw;

        Assert.Equal(200, (await host.GetAsync("/", "User-Agent: Mozilla/5.0")).Status);
        await host.StopAsync();
        var warning = Assert.Single(warnings);
        Assert.Equal("record_failed", warning.Code);
        Assert.IsType<InvalidOperationException>(warning.Error);
    }

    [Fact]
    public async Task ASlowRecordDoesNotDelayTheResponse()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        using var gate = new ManualResetEventSlim();
        using var entered = new ManualResetEventSlim();
        var (host, zw) = await StartAsync(db, o => o.ViewsRule = _ =>
        {
            entered.Set();
            gate.Wait(TimeSpan.FromSeconds(30));
            return true;
        });
        await using var _ = host;
        await using var __ = zw;

        // The answer is complete while the record is still inside the views rule.
        var answer = await host.GetAsync("/", "User-Agent: Mozilla/5.0");
        Assert.Equal(200, answer.Status);
        Assert.Equal("<p>home</p>", answer.Body);
        Assert.True(entered.Wait(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
        Assert.False(gate.IsSet);

        gate.Set();
        Assert.Equal("/", (string)(await EventsAsync(host, db, zw)).Single()["name"]!);
    }

    [Fact]
    public async Task ZaehlwerkBeforeUsePathBaseStillServesButRecordsWithoutThePathBase()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var zw = ZaehlwerkService.Create(Options(db, o => o.BasePath = "/app/zw"));
        await using var __ = zw;
        await using var host = await KestrelHost.StartAsync(_ => { }, app =>
        {
            app.UseZaehlwerk(zw);
            app.UsePathBase("/app");
            app.UseRouting();
            Endpoints(app, zw);
        });

        // Serving matches the raw target, so the order does not matter for it ...
        Assert.Equal(200, (await host.GetAsync("/app/zw/api/v1/meta", "X-Admin: yes")).Status);
        // ... but the middleware ran before the path base was split off, so the template lacks it.
        Assert.Equal(200, (await host.GetAsync("/app/orders/7", "User-Agent: Mozilla/5.0")).Status);
        Assert.Equal("/orders/:id", (string)(await EventsAsync(host, db, zw)).Single()["name"]!);
    }

    // ---- serving -----------------------------------------------------------------------

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task TheBasePathServesTheDashboardTheApiAndTheCollector(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        var page = await host.GetAsync("/zw/");
        Assert.Equal(200, page.Status);
        Assert.StartsWith("text/html", page.Header("content-type"), StringComparison.Ordinal);
        Assert.Contains("default-src", page.Header("content-security-policy"), StringComparison.Ordinal);

        var redirect = await host.GetAsync("/zw?x=1");
        Assert.Equal(308, redirect.Status);
        Assert.Equal("/zw/?x=1", redirect.Header("location"));

        // Authorize gets the HttpContext: the test's rule reads a header of it.
        Assert.Equal(403, (await host.GetAsync("/zw/api/v1/meta")).Status);
        var meta = await host.GetAsync("/zw/api/v1/meta", "X-Admin: yes");
        Assert.Equal(200, meta.Status);
        using (var doc = JsonDocument.Parse(meta.Body))
        {
            Assert.Equal("shop", doc.RootElement.GetProperty("app").GetString());
        }

        var beacon = await host.SendAsync(
            "POST",
            "/zw/collect",
            ["Content-Type: text/plain", "Sec-Fetch-Site: same-origin", "User-Agent: Mozilla/5.0"],
            """{"route":"/orders/:id"}""");
        Assert.Equal(204, beacon.Status);
        Assert.Equal("/orders/:id", (string)(await EventsAsync(host, db, zw)).Single()["name"]!);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task TheBasePathIsNotRecordedAsAView(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        await host.GetAsync("/zw/", "User-Agent: Mozilla/5.0");
        await host.GetAsync("/zw/dashboard.js", "User-Agent: Mozilla/5.0");
        Assert.Empty(await EventsAsync(host, db, zw));
    }

    [Fact]
    public async Task TheHeadersOfTheHandlerAreSentOncePerLine()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        var page = await host.GetAsync("/zw/dashboard.js");
        Assert.Equal(200, page.Status);
        Assert.NotNull(page.Header("etag"));
        Assert.Equal("nosniff", page.Header("x-content-type-options"));
        var again = await host.GetAsync("/zw/dashboard.js", $"If-None-Match: {page.Header("etag")}");
        Assert.Equal(304, again.Status);
        Assert.Equal(string.Empty, again.Body);
    }

    // ---- what the server does to the path before the middleware ------------------------

    // Kestrel keeps `//` and `%2F` in Request.Path and removes dot segments, `%2e%2e` too; the raw target
    // stays in IHttpRequestFeature.RawTarget, which the middleware reads.

    [Theory]
    [InlineData("/zw//api/v1/meta")]
    [InlineData("/zw/api/v1/meta/")]
    [InlineData("/zw/api/v1/../v1/meta")]
    [InlineData("/zw/./api/v1/meta")]
    [InlineData("/zw/%2e%2e/zw/api/v1/meta")]
    [InlineData("/zw/api%2Fv1/meta")]
    public async Task AnOddPathBelowTheBasePathIsTheHandlers404(string target)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        var answer = await host.GetAsync(target, "X-Admin: yes");
        Assert.Equal(404, answer.Status);
        Assert.Equal("""{"error":"not_found"}""", answer.Body);
    }

    [Theory]
    [InlineData("//zw/api/v1/meta", "//zw/api/v1/meta")]
    [InlineData("/zw%2Fapi/v1/meta", "/zw%2Fapi/v1/meta")]
    [InlineData("/%7Ezw/api/v1/meta", "/~zw/api/v1/meta")]
    [InlineData("/ZW/api/v1/meta", "/ZW/api/v1/meta")]
    [InlineData("/x/../zw/api/v1/meta", "/zw/api/v1/meta")]
    [InlineData("/a/%2e%2e/zw/api/v1/meta", "/zw/api/v1/meta")]
    public async Task AnOddPathOutsideTheBasePathBelongsToTheApp(string target, string seenByTheApp)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        // Not the base path as sent, so Zählwerk serves nothing, even to a caller the rule would allow;
        // the app's routing sees what the server made of the path (here only the fallback answers).
        var answer = await host.GetAsync(target, "X-Admin: yes");
        Assert.Equal(200, answer.Status);
        Assert.Equal($"app saw {seenByTheApp}", answer.Body);
        Assert.Empty(await EventsAsync(host, db, zw));
    }

    [Fact]
    public async Task AnAbsoluteFormTargetFallsBackToThePathTheServerParsed()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var (host, zw) = await StartAsync(db);
        await using var _ = host;
        await using var __ = zw;

        var answer = await host.GetAsync($"http://127.0.0.1:{host.Port}/zw/api/v1/meta", "X-Admin: yes");
        Assert.Equal(200, answer.Status);
    }

    // ---- wiring ------------------------------------------------------------------------

    [Fact]
    public async Task AUsePathBaseIsPartOfTheBasePathAndOfTheRecordedRoute()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var zw = ZaehlwerkService.Create(Options(db, o => o.BasePath = "/app/zw"));
        await using var __ = zw;
        await using var host = await KestrelHost.StartAsync(_ => { }, app =>
        {
            app.UsePathBase("/app");
            app.UseRouting();
            app.UseZaehlwerk(zw);
            Endpoints(app, zw);
        });

        Assert.Equal(200, (await host.GetAsync("/app/zw/api/v1/meta", "X-Admin: yes")).Status);
        Assert.Equal(200, (await host.GetAsync("/app/orders/7", "User-Agent: Mozilla/5.0")).Status);
        Assert.Equal("/app/orders/:id", (string)(await EventsAsync(host, db, zw)).Single()["name"]!);
    }

    [Fact]
    public async Task TheRegisteredServiceIsUsedAndDisposedWithTheHost()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        ZaehlwerkService? created = null;
        var host = await KestrelHost.StartAsync(
            b => b.Services.AddZaehlwerk(_ => Options(db)),
            app =>
            {
                app.UseZaehlwerk();
                created = app.Services.GetRequiredService<ZaehlwerkService>();
                Endpoints(app, created);
            });
        Assert.Equal(200, (await host.GetAsync("/zw/api/v1/meta", "X-Admin: yes")).Status);
        await host.DisposeAsync();

        // A disposed service answers 503 where it would have answered.
        var after = await created!.HandleAsync(new HttpRequest { Method = "GET", Path = "/zw/api/v1/meta" }, ct: TestContext.Current.CancellationToken);
        Assert.Equal(503, after.Status);
    }

    [Fact]
    public async Task AWrongSettingStopsStartUp()
    {
        var error = await Assert.ThrowsAsync<ZaehlwerkConfigException>(() => KestrelHost.StartAsync(
            b => b.Services.AddZaehlwerk(new ZaehlwerkOptions { Profile = "no-such-profile" }),
            app => app.UseZaehlwerk()));
        Assert.Equal("profile", error.Setting);
    }

    [Fact]
    public void TheCoreAssemblyReferencesNoAspNetCore()
    {
        var core = typeof(ZaehlwerkService).Assembly.GetReferencedAssemblies().Select(a => a.Name!);
        Assert.DoesNotContain(core, n => n.StartsWith("Microsoft.AspNetCore", StringComparison.Ordinal));
        var adapter = typeof(ZaehlwerkMiddleware).Assembly.GetReferencedAssemblies().Select(a => a.Name!);
        Assert.Contains("Zaehlwerk", adapter);
    }

    [Fact]
    public void TheMountIsTheBasePathAndWhatIsBelowIt()
    {
        Assert.True(ZaehlwerkMiddleware.InMount("/zw", "/zw"));
        Assert.True(ZaehlwerkMiddleware.InMount("/zw/x", "/zw"));
        Assert.False(ZaehlwerkMiddleware.InMount("/zwx", "/zw"));
        Assert.False(ZaehlwerkMiddleware.InMount("/", "/zw"));
        Assert.True(ZaehlwerkMiddleware.InMount("/anything", "/"));
    }

    [Fact]
    public void TheRouteOfAnEndpointWithoutOneIsNull()
    {
        Assert.Null(RouteTemplate.Of(new DefaultHttpContext()));
    }
}
