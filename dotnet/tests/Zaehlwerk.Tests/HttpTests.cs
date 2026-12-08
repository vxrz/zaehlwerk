using System.Text;
using Xunit;
using Zaehlwerk.Internal;
using Zaehlwerk.Internal.Http;

namespace Zaehlwerk.Tests;

/// <summary>The handler's own rules: routing, headers, the collector's origin, body and limits, authorize, and closing.</summary>
public class HttpTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly KeyValuePair<string, string>[] Same =
    [
        new("host", "zw.example"),
        new("content-type", "text/plain"),
        new("sec-fetch-site", "same-origin"),
    ];

    private static ZaehlwerkOptions Options(TestDb db, Action<ZaehlwerkOptions>? configure = null)
    {
        var options = new ZaehlwerkOptions
        {
            Profile = "product",
            App = "steward",
            Database = db.Options,
            Jobs = JobsMode.Manual,
            Collector = new CollectorOptions { Routes = ["/monitors", "/"] },
            Authorize = (_, _) => ValueTask.FromResult(true),
            OnWarning = _ => { },
        };
        configure?.Invoke(options);
        return options;
    }

    private static KeyValuePair<string, string> H(string name, string value) => new(name, value);

    private static HttpRequest Get(string path, string? query = null, params KeyValuePair<string, string>[] headers) =>
        new() { Method = "GET", Path = path, Query = query, Headers = headers };

    private static HttpRequest Beacon(string route, IEnumerable<KeyValuePair<string, string>>? headers = null) =>
        new()
        {
            Method = "POST",
            Path = "/zw/collect",
            Headers = headers ?? Same,
            Body = new MemoryStream(Encoding.UTF8.GetBytes($"{{\"route\":\"{route}\"}}")),
        };

    // ---- routing -------------------------------------------------------------------

    [Theory]
    [InlineData("//zw/api/v1/meta")]
    [InlineData("/zw//api/v1/meta")]
    [InlineData("/zw/api/v1/meta/")]
    [InlineData("/zw/api/v1/../v1/meta")]
    [InlineData("/zw/x/../api/v1/meta")]
    [InlineData("/zw/./api/v1/meta")]
    [InlineData("/zw/api%2Fv1/meta")]
    [InlineData("/zw%2Fapi/v1/meta")]
    [InlineData("/zw/api/v1%2Fmeta")]
    [InlineData("/zw/%2e%2e/zw/api/v1/meta")]
    [InlineData("/zw/dashboard.js/")]
    [InlineData("/zw//dashboard.js")]
    [InlineData("/zw/%2e%2e/dashboard.js")]
    [InlineData("/zw/dashboard%2Ejs")]
    [InlineData("/zw/../zaehlwerk-dashboard.js")]
    [InlineData("/zw/zaehlwerk-dashboard.js")]
    [InlineData("/zw/schema/sqlite/0001_zw_init.sql")]
    [InlineData("/zw/collect/")]
    [InlineData("/ZW/api/v1/meta")]
    [InlineData("")]
    [InlineData("*")]
    public async Task OnlyTheExactPathsAreFound(string path)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var res = await zw.HandleAsync(Get(path), null, Ct);
        Assert.Equal(404, res.Status);
        Assert.Equal("{\"error\":\"not_found\"}", res.Text);
    }

    [Fact]
    public async Task ThePathsThatExistAnswer()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        foreach (var path in new[] { "/zw/", "/zw", "/zw/dashboard.js", "/zw/api/v1/meta" })
        {
            Assert.NotEqual(404, (await zw.HandleAsync(Get(path), null, Ct)).Status);
        }
    }

    [Fact]
    public async Task ARootBasePathServesTheDashboardAtTheRoot()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.BasePath = "/"));
        Assert.Equal(200, (await zw.HandleAsync(Get("/"), null, Ct)).Status);
        Assert.Equal(200, (await zw.HandleAsync(Get("/dashboard.js"), null, Ct)).Status);
        Assert.Equal(200, (await zw.HandleAsync(Get("/api/v1/meta"), null, Ct)).Status);
        Assert.Equal(404, (await zw.HandleAsync(Get("/zw/"), null, Ct)).Status);
        Assert.Equal(404, (await zw.HandleAsync(Get(""), null, Ct)).Status);
    }

    [Fact]
    public async Task ATrailingSlashOfTheBasePathIsDropped()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.BasePath = "/stats/"));
        Assert.Equal(200, (await zw.HandleAsync(Get("/stats/api/v1/meta"), null, Ct)).Status);
        Assert.Equal(308, (await zw.HandleAsync(Get("/stats"), null, Ct)).Status);
    }

    // ---- headers --------------------------------------------------------------------

    [Theory]
    [InlineData("a=1\r\nSet-Cookie: x=1", "/zw/?a=1Set-Cookie:%20x=1")]
    [InlineData("a=%0d%0aSet-Cookie:x", "/zw/?a=%0d%0aSet-Cookie:x")]
    [InlineData("\tx\n=\r1", "/zw/?x=1")]
    [InlineData("q=ü \"x\"<>'", "/zw/?q=%C3%BC%20%22x%22%3C%3E%27")]
    [InlineData("a=1#frag", "/zw/?a=1")]
    [InlineData("\r\n", "/zw/")]
    [InlineData("", "/zw/")]
    public async Task TheRedirectsLocationHasNoLineBreakAndKeepsTheQuery(string query, string location)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var res = await zw.HandleAsync(Get("/zw", query), null, Ct);
        Assert.Equal(308, res.Status);
        Assert.Equal(location, res.Header("location"));
    }

    [Fact]
    public async Task NoResponseHeaderCarriesALineBreakWhateverTheInput()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Collector = new CollectorOptions
        {
            Routes = ["/monitors"],
            Origins = ["https://app.example"],
        }));
        var nasty = "evil\r\nX-Injected: 1";
        var requests = new List<HttpRequest>
        {
            Get("/zw", "a=" + nasty),
            Get("/zw/", "a=" + nasty),
            Get("/zw/api/v1/stats", "metrics=" + nasty + "&period=3d"),
            Get("/zw/api/v1/access-log", "actor=" + nasty + "&format=csv"),
            Get("/zw/dashboard.js", null, H("if-none-match", nasty)),
            Get("/zw/" + nasty),
            new HttpRequest { Method = "POST", Path = "/zw/collect", Headers = [new("origin", "https://app.example"), new("host", nasty), new("content-type", "text/plain\r\nX: y")], Body = new MemoryStream("{}"u8.ToArray()) },
            new HttpRequest { Method = nasty, Path = "/zw/collect" },
        };
        foreach (var request in requests)
        {
            var res = await zw.HandleAsync(request, null, Ct);
            Assert.All(res.Headers, h =>
            {
                Assert.DoesNotContain('\r', h.Key + h.Value);
                Assert.DoesNotContain('\n', h.Key + h.Value);
            });
        }
    }

    [Fact]
    public async Task RepeatedHeaderLinesAreOneValueAndAreTrimmed()
    {
        var request = Get(
            "/",
            null,
            new("X-Forwarded-For", " 198.51.100.1 "),
            new("x-forwarded-for", "\t203.0.113.2\r\n"),
            new("X-FORWARDED-FOR", "203.0.113.3"));
        Assert.Equal("198.51.100.1, 203.0.113.2, 203.0.113.3", request.Header("x-forwarded-for"));
        Assert.Null(request.Header("x-missing"));
        await Task.CompletedTask;
    }

    // ---- the collector's origin --------------------------------------------------------

    private static async Task<int> PostAsync(ZaehlwerkService zw, params (string Name, string Value)[] headers)
    {
        var all = new List<KeyValuePair<string, string>> { new("content-type", "text/plain") };
        all.AddRange(headers.Select(h => new KeyValuePair<string, string>(h.Name, h.Value)));
        return (await zw.HandleAsync(Beacon("/monitors", all), new HandlerContext { RemoteAddress = "198.51.100.1" }, Ct)).Status;
    }

    [Theory]
    [InlineData("https://zw.example", "zw.example", 204)]
    [InlineData("https://ZW.Example", "zw.example", 204)]
    [InlineData("https://zw.example:443", "zw.example", 204)]
    [InlineData("http://zw.example:80", "zw.example", 204)]
    [InlineData("https://zw.example", "ZW.EXAMPLE:443", 204)]
    [InlineData("http://zw.example", "zw.example:80", 204)]
    [InlineData("https://zw.example:8443", "zw.example:8443", 204)]
    [InlineData("https://zw.example:8443", "zw.example", 403)]
    [InlineData("https://zw.example", "zw.example:8443", 403)]
    [InlineData("https://zw.example:0443", "zw.example", 204)]
    [InlineData("https://zw.example:٤٤٣", "zw.example", 403)]
    [InlineData("https://zw.example", "zw.example:٤٤٣", 403)]
    [InlineData("https://zw.example:99999", "zw.example", 403)]
    [InlineData("https://zw.example.evil.example", "zw.example", 403)]
    [InlineData("https://evil.example/@zw.example", "zw.example", 403)]
    [InlineData("https://zw.example@evil.example", "zw.example", 403)]
    [InlineData("https://evil.example", "evil.example/@zw.example", 403)]
    [InlineData("not a url", "zw.example", 403)]
    [InlineData("null", "zw.example", 204)]
    public async Task AnOriginIsComparedByHostAsAUrlReadsIt(string origin, string host, int status)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        Assert.Equal(status, await PostAsync(zw, ("origin", origin), ("host", host)));
    }

    [Fact]
    public async Task AForwardedHostCountsOnlyBehindATrustedProxy()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var open = ZaehlwerkService.Create(Options(db));
        Assert.Equal(403, await PostAsync(open, ("origin", "https://front.example"), ("host", "zw.example"), ("x-forwarded-host", "front.example")));
        await using var db2 = await TestDb.OpenAsync("sqlite");
        await using var trusted = ZaehlwerkService.Create(Options(db2, o => o.TrustProxy = TrustProxyOptions.FromHops(1)));
        Assert.Equal(204, await PostAsync(trusted, ("origin", "https://front.example"), ("host", "zw.example"), ("x-forwarded-host", "other.example, FRONT.example:443")));
        Assert.Equal(403, await PostAsync(trusted, ("origin", "https://front.example"), ("host", "zw.example"), ("x-forwarded-host", "other.example")));
    }

    [Fact]
    public async Task ARequestWithOnlyAnAllowedOriginGetsItsCorsHeaders()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Collector = new CollectorOptions { Routes = ["/monitors"], Origins = ["https://app.example"] }));
        var res = await zw.HandleAsync(
            Beacon("/monitors", [new("content-type", "text/plain"), new("origin", "https://app.example"), new("host", "zw.example")]),
            new HandlerContext { RemoteAddress = "198.51.100.1" },
            Ct);
        Assert.Equal(204, res.Status);
        Assert.Equal("https://app.example", res.Header("access-control-allow-origin"));
        Assert.Equal("origin", res.Header("vary"));
    }

    // ---- the collector's body and limits --------------------------------------------------

    /// <summary>A body that never ends and counts what is read from it.</summary>
    private sealed class Endless : Stream
    {
        public long BytesRead { get; private set; }

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override void Flush()
        {
        }

        public override int Read(byte[] buffer, int offset, int count) => Fill(buffer.AsSpan(offset, count));

        public override int Read(Span<byte> buffer) => Fill(buffer);

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) => new(Fill(buffer.Span));

        private int Fill(Span<byte> buffer)
        {
            buffer.Fill((byte)'x');
            BytesRead += buffer.Length;
            return buffer.Length;
        }

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    [Fact]
    public async Task ABodyOverTheLimitIsAnsweredWithoutReadingTheRest()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Collector = new CollectorOptions { Routes = ["/monitors"], BodyLimit = 512 }));
        var body = new Endless();
        var res = await zw.HandleAsync(
            new HttpRequest { Method = "POST", Path = "/zw/collect", Headers = Same, Body = body },
            new HandlerContext { RemoteAddress = "198.51.100.1" },
            Ct);
        Assert.Equal(413, res.Status);
        Assert.Equal("{\"error\":\"payload_too_large\"}", res.Text);
        Assert.InRange(body.BytesRead, 513, 513);
    }

    [Fact]
    public async Task AContentLengthOverTheLimitReadsNothing()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var body = new Endless();
        var res = await zw.HandleAsync(
            new HttpRequest { Method = "POST", Path = "/zw/collect", Headers = [.. Same, new("content-length", "1025")], Body = body },
            new HandlerContext { RemoteAddress = "198.51.100.1" },
            Ct);
        Assert.Equal(413, res.Status);
        Assert.Equal(0, body.BytesRead);
    }

    [Theory]
    [InlineData(1024, 204)]
    [InlineData(1025, 413)]
    public async Task TheBodyLimitIsInclusive(int size, int status)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var json = "{\"route\":\"/monitors\",\"referrer\":\"" + new string('x', size - 35) + "\"}";
        Assert.Equal(size, Encoding.UTF8.GetByteCount(json));
        var res = await zw.HandleAsync(
            new HttpRequest { Method = "POST", Path = "/zw/collect", Headers = Same, Body = new MemoryStream(Encoding.UTF8.GetBytes(json)) },
            new HandlerContext { RemoteAddress = "198.51.100.1" },
            Ct);
        Assert.Equal(status, res.Status);
    }

    [Fact]
    public async Task XForwardedForCountsOnlyWithTrustProxyAndRepeatedLinesAreOneList()
    {
        // Two requests from one connection, behind a proxy that is not trusted: one client.
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Collector = new CollectorOptions { Routes = ["/monitors"], RateLimit = 1 }));
        var ctx = new HandlerContext { RemoteAddress = "10.0.0.1" };
        Assert.Equal(204, (await zw.HandleAsync(Beacon("/monitors", [.. Same, new("x-forwarded-for", "203.0.113.1")]), ctx, Ct)).Status);
        Assert.Equal(429, (await zw.HandleAsync(Beacon("/monitors", [.. Same, new("x-forwarded-for", "203.0.113.2")]), ctx, Ct)).Status);

        // Trusted: the clients differ, but a client cannot hide behind a line of its own, the last line is the proxy's.
        await using var db2 = await TestDb.OpenAsync("sqlite");
        await using var trusted = ZaehlwerkService.Create(Options(db2, o =>
        {
            o.TrustProxy = TrustProxyOptions.FromHops(1);
            o.Collector = new CollectorOptions { Routes = ["/monitors"], RateLimit = 1 };
        }));
        Assert.Equal(204, (await trusted.HandleAsync(Beacon("/monitors", [.. Same, new("x-forwarded-for", "198.51.100.9"), new("X-Forwarded-For", "203.0.113.1")]), ctx, Ct)).Status);
        Assert.Equal(429, (await trusted.HandleAsync(Beacon("/monitors", [.. Same, new("x-forwarded-for", "198.51.100.8, 203.0.113.1")]), ctx, Ct)).Status);
        Assert.Equal(204, (await trusted.HandleAsync(Beacon("/monitors", [.. Same, new("x-forwarded-for", "198.51.100.8, 203.0.113.2")]), ctx, Ct)).Status);
    }

    [Fact]
    public async Task ABeaconIsAViewOfItsRouteAndADroppedOneIsCounted()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Identify = r => r as string));
        var ctx = new HandlerContext { RemoteAddress = "198.51.100.1", Request = "u1" };
        Assert.Equal(204, (await zw.HandleAsync(Beacon("/monitors"), ctx, Ct)).Status);
        Assert.Equal(400, (await zw.HandleAsync(Beacon("/secret"), ctx, Ct)).Status);
        var events = await db.AllAsync("SELECT kind, name FROM zw_events");
        Assert.Equal([("view", "/monitors")], events.Select(e => ((string)e["kind"]!, (string)e["name"]!)));
        var meta = JsonTree.Parse((await zw.HandleAsync(Get("/zw/api/v1/meta"), null, Ct)).Body) as JObject;
        Assert.Equal(1.0, meta!["collector_rejected"]);
    }

    // ---- authorize -----------------------------------------------------------------------

    [Fact]
    public async Task AuthorizeRunsOnEveryEndpointWithTheRightAction()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var asked = new List<(string, ZaehlwerkAction)>();
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Authorize = (r, action) =>
        {
            asked.Add(((r as HttpRequest)!.Path, action));
            return ValueTask.FromResult(action == ZaehlwerkAction.Audit);
        }));
        Assert.Equal(403, (await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=3d"), null, Ct)).Status);
        Assert.Equal(403, (await zw.HandleAsync(Get("/zw/api/v1/meta"), null, Ct)).Status);
        Assert.Equal(200, (await zw.HandleAsync(Get("/zw/api/v1/access-log"), null, Ct)).Status);
        Assert.Equal(
            [
                ("/zw/api/v1/stats", ZaehlwerkAction.View),
                ("/zw/api/v1/meta", ZaehlwerkAction.View),
                ("/zw/api/v1/access-log", ZaehlwerkAction.Audit),
            ],
            asked);
    }

    [Fact]
    public async Task WithoutAuthorizeEveryEndpointIsForbiddenAndTheOthersArePublic()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Authorize = null));
        foreach (var path in new[] { "/zw/api/v1/meta", "/zw/api/v1/stats", "/zw/api/v1/access-log" })
        {
            var res = await zw.HandleAsync(Get(path), null, Ct);
            Assert.Equal(403, res.Status);
            Assert.Equal("{\"error\":\"forbidden\"}", res.Text);
        }
        Assert.Equal(200, (await zw.HandleAsync(Get("/zw/"), null, Ct)).Status);
        Assert.Equal(204, await PostAsync(zw));
    }

    [Fact]
    public async Task AnAuthorizeThatThrowsIsA500AndOnlyTrueAllows()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var fail = true;
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Authorize = (_, _) => fail ? throw new InvalidOperationException("invented") : ValueTask.FromResult(false)));
        var res = await zw.HandleAsync(Get("/zw/api/v1/meta"), null, Ct);
        Assert.Equal(500, res.Status);
        Assert.Equal("{\"error\":\"internal\"}", res.Text);
        fail = false;
        Assert.Equal(403, (await zw.HandleAsync(Get("/zw/api/v1/meta"), null, Ct)).Status);
    }

    [Fact]
    public async Task AFaultedOrAsynchronousAuthorizeIsAwaitedAndAFailureIsA500WithNoData()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var fault = false;
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Authorize = async (_, _) =>
        {
            await Task.Yield();
            return fault ? throw new InvalidOperationException("invented secret") : true;
        }));
        Assert.Equal(200, (await zw.HandleAsync(Get("/zw/api/v1/meta"), null, Ct)).Status);
        fault = true;
        foreach (var path in new[] { "/zw/api/v1/meta", "/zw/api/v1/stats", "/zw/api/v1/access-log" })
        {
            var res = await zw.HandleAsync(Get(path, "metrics=events&period=3d"), null, Ct);
            Assert.Equal(500, res.Status);
            Assert.Equal("{\"error\":\"internal\"}", res.Text);
        }
    }

    [Fact]
    public async Task AFaultedRateLimitKeyFallsBackToTheAddress()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Collector = new CollectorOptions
        {
            Routes = ["/monitors"],
            RateLimitKey = async _ =>
            {
                await Task.Yield();
                throw new InvalidOperationException("invented");
            },
        }));
        Assert.Equal(204, await PostAsync(zw));
    }

    [Fact]
    public async Task TheFrameworksRequestIsWhatAuthorizeIdentifyAndTheRateLimitKeyGet()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var seen = new List<object?>();
        var mine = new object();
        await using var zw = ZaehlwerkService.Create(Options(db, o =>
        {
            o.Authorize = (r, _) =>
            {
                seen.Add(r);
                return ValueTask.FromResult(true);
            };
            o.Identify = r =>
            {
                seen.Add(r);
                return "admin@invented.example";
            };
            o.Collector = new CollectorOptions
            {
                Routes = ["/monitors"],
                RateLimitKey = r =>
                {
                    seen.Add(r);
                    return ValueTask.FromResult<string?>("k");
                },
            };
        }));
        await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=3d"), new HandlerContext { Request = mine }, Ct);
        await zw.HandleAsync(Beacon("/monitors"), new HandlerContext { Request = mine, RemoteAddress = "198.51.100.1" }, Ct);
        Assert.All(seen, r => Assert.Same(mine, r));
        Assert.True(seen.Count >= 4);
        var log = await db.AllAsync("SELECT actor FROM zw_access_log");
        Assert.Equal("admin@invented.example", log.Single()["actor"]);
    }

    [Fact]
    public async Task TheActorOfTheContextNamesTheAccessLogEntry()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=3d"), new HandlerContext { Actor = "auditor@invented.example" }, Ct);
        await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=3d"), null, Ct);
        var log = await db.AllAsync("SELECT actor FROM zw_access_log ORDER BY id");
        Assert.Equal(["auditor@invented.example", "anonymous"], log.Select(r => (string)r["actor"]!));
    }

    // ---- the question and the log ----------------------------------------------------------

    [Fact]
    public async Task MaxPeriodDaysIsEnforcedByTheHandler()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.MaxPeriodDays = 30));
        var ok = await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=30d"), null, Ct);
        Assert.Equal(200, ok.Status);
        var tooLong = await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=31d"), null, Ct);
        Assert.Equal(400, tooLong.Status);
        Assert.Equal(
            "{\"error\":\"invalid_question\",\"message\":\"the period covers 31 days; the longest allowed is 30 (maxPeriodDays)\"}",
            tooLong.Text);
        var meta = (JObject)JsonTree.Parse((await zw.HandleAsync(Get("/zw/api/v1/meta"), null, Ct)).Body)!;
        Assert.Equal(30.0, meta["max_period_days"]);
    }

    [Theory]
    [InlineData("constructor")]
    [InlineData("__proto__")]
    [InlineData("toString")]
    [InlineData("hasOwnProperty")]
    public async Task AFilterNamedLikeAnObjectPropertyIsRefusedAsTheTypeScriptHandlerDoes(string name)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var res = await zw.HandleAsync(Get("/zw/api/v1/stats", $"metrics=events&period=3d&filter.{name}=x"), null, Ct);
        Assert.Equal(400, res.Status);
        Assert.Equal($"{{\"error\":\"invalid_question\",\"message\":\"filter.{name} is given more than once\"}}", res.Text);
    }

    [Theory]
    [InlineData("a", "a")]
    [InlineData("a,b", "\"a,b\"")]
    [InlineData("say \"hi\"", "\"say \"\"hi\"\"\"")]
    [InlineData("=SUM(A1)", "'=SUM(A1)")]
    [InlineData("-1", "'-1")]
    [InlineData("+1", "'+1")]
    [InlineData("@x", "'@x")]
    [InlineData("\tx", "'\tx")]
    [InlineData("\rx", "\"'\rx\"")]
    [InlineData("=a,b", "\"'=a,b\"")]
    [InlineData("a\nb", "\"a\nb\"")]
    [InlineData("", "")]
    public void ACsvCellIsQuotedAndDefusedAgainstFormulas(string value, string cell)
    {
        Assert.Equal(cell, HttpApi.CsvCell(value));
    }

    [Theory]
    [InlineData("limit=0")]
    [InlineData("limit=1001")]
    [InlineData("limit=%2B5")]
    [InlineData("limit=١")]
    [InlineData("limit=1234567890123456")]
    [InlineData("before=0")]
    [InlineData("before=9007199254740992")]
    public async Task TheAccessLogRefusesNumbersOutsideTheirRange(string query)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var res = await zw.HandleAsync(Get("/zw/api/v1/access-log", query), null, Ct);
        Assert.Equal(400, res.Status);
        Assert.StartsWith("{\"error\":\"invalid_question\",\"message\":\"", res.Text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task TheAccessLogPagesWithNextAndExportsCsv()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o =>
        {
            o.Profile = "workforce";
            o.Identify = _ => "=SUM(A1)";
        }));
        for (var i = 0; i < 3; i++)
        {
            await zw.HandleAsync(Get("/zw/api/v1/stats", "metrics=events&period=3d"), null, Ct);
        }
        var page = await zw.HandleAsync(Get("/zw/api/v1/access-log", "limit=2&format=csv"), null, Ct);
        Assert.Equal(200, page.Status);
        Assert.Equal("text/csv; charset=utf-8", page.Header("content-type"));
        Assert.NotNull(page.Header("x-zaehlwerk-next"));
        var lines = page.Text.Split("\r\n");
        Assert.Equal("at,actor,action,outcome,question", lines[0]);
        Assert.StartsWith("20", lines[1], StringComparison.Ordinal);
        Assert.Contains(",'=SUM(A1),access_log,answered,", lines[1], StringComparison.Ordinal);
        Assert.Equal(string.Empty, lines[^1]);
        var next = await zw.HandleAsync(Get("/zw/api/v1/access-log", $"limit=2&before={page.Header("x-zaehlwerk-next")}"), null, Ct);
        Assert.Equal(200, next.Status);
        Assert.Null(next.Header("x-zaehlwerk-next"));
    }

    // ---- closing ------------------------------------------------------------------------------

    [Fact]
    public async Task ADisposedServiceAnswers503WhereItWouldAnswerAndNeverTouchesTheDatabase()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var zw = ZaehlwerkService.Create(Options(db));
        await zw.Ready;
        await zw.DisposeAsync();
        foreach (var request in new[] { Get("/zw/"), Get("/zw/dashboard.js"), Get("/zw/api/v1/meta"), Beacon("/monitors") })
        {
            var res = await zw.HandleAsync(request, new HandlerContext { RemoteAddress = "198.51.100.1" }, Ct);
            Assert.Equal(503, res.Status);
            Assert.Equal("{\"error\":\"unavailable\"}", res.Text);
        }
        Assert.Equal(404, (await zw.HandleAsync(Get("/zw/nothing"), null, Ct)).Status);
        Assert.Equal(405, (await zw.HandleAsync(new HttpRequest { Method = "POST", Path = "/zw/api/v1/meta" }, null, Ct)).Status);
    }

    // ---- the dashboard -------------------------------------------------------------------------

    [Fact]
    public async Task TheBundleIsServedFromTheEmbeddedFilesWithEtagAndNoSniff()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db));
        var res = await zw.HandleAsync(Get("/zw/dashboard.js"), null, Ct);
        Assert.Equal(200, res.Status);
        Assert.Equal(Assets.Read("zaehlwerk-dashboard.js"), res.Body);
        Assert.Equal("text/javascript; charset=utf-8", res.Header("content-type"));
        Assert.Equal("no-cache", res.Header("cache-control"));
        Assert.Equal("nosniff", res.Header("x-content-type-options"));
        var etag = res.Header("etag")!;
        Assert.Matches("^\"[A-Za-z0-9_-]{32}\"$", etag);
        foreach (var inm in new[] { etag, "W/" + etag, "*", "\"a\", " + etag })
        {
            var again = await zw.HandleAsync(Get("/zw/dashboard.js", null, H("If-None-Match", inm)), null, Ct);
            Assert.Equal(304, again.Status);
            Assert.Empty(again.Body);
        }
        Assert.Equal(200, (await zw.HandleAsync(Get("/zw/dashboard.js", null, H("if-none-match", "\"x\"")), null, Ct)).Status);
    }

    [Fact]
    public async Task ThePageCarriesTheCspAndEscapesTheTitle()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        await using var zw = ZaehlwerkService.Create(Options(db, o => o.Dashboard = new DashboardOptions { Title = "A <b>\"&'", Locale = Locale.De }));
        var res = await zw.HandleAsync(Get("/zw/"), null, Ct);
        Assert.Equal(
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
            res.Header("content-security-policy"));
        Assert.Equal("no-referrer", res.Header("referrer-policy"));
        Assert.Equal("nosniff", res.Header("x-content-type-options"));
        Assert.Contains("<title>A &lt;b&gt;&quot;&amp;&#39;</title>", res.Text, StringComparison.Ordinal);
        Assert.Contains("<html lang=\"de\">", res.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("theme.css", res.Text, StringComparison.Ordinal);
    }

    // ---- helpers ------------------------------------------------------------------------------

    [Theory]
    [InlineData("https://zw.example", "zw.example")]
    [InlineData("https://ZW.example:443/x?y#z", "zw.example")]
    [InlineData("http://zw.example:443", "zw.example:443")]
    [InlineData("http://zw.example:0080", "zw.example")]
    [InlineData("ftp://zw.example:21", "zw.example")]
    [InlineData("https://[::1]:8443", "[::1]:8443")]
    [InlineData("https://zw.example:", "zw.example")]
    [InlineData("foo:bar", "")]
    [InlineData("foo://zw.example:1234", "zw.example:1234")]
    [InlineData("https://zw.example:٤", null)]
    [InlineData("https://zw.example:65536", null)]
    [InlineData("https://", null)]
    [InlineData("zw.example", null)]
    [InlineData("not a url", null)]
    [InlineData("https://b\u00fccher.example:8443", "xn--bcher-kva.example:8443")]
    [InlineData("https://B\u00dcCHER.example", "xn--bcher-kva.example")]
    [InlineData("https://zw.example.:8443", "zw.example.:8443")]
    [InlineData("https://zw.example.:443", "zw.example.")]
    [InlineData("http://0x7f.1:80", "127.0.0.1")]
    [InlineData("http://0x7f.1:8080", "127.0.0.1:8080")]
    [InlineData("http://2130706433:81", "127.0.0.1:81")]
    [InlineData("http://user:pw@zw.example:8443", "zw.example:8443")]
    [InlineData("http://user@zw.example:80", "zw.example")]
    [InlineData("http://[::1.02.3.4]:80", null)]
    [InlineData("http://[::1.2.3.4]:80", "[::102:304]")]
    public void AUrlHostKeepsItsPortUnlessItIsTheDefault(string url, string? host)
    {
        Assert.Equal(host, UrlHost.HostWithPort(url));
    }

    [Fact]
    public void ALongNonAsciiLabelIsRefusedWhereTheUrlStandardWouldAcceptIt()
    {
        // .NET's IdnMapping enforces the 63-character DNS limit on the encoded label; WHATWG
        // does not. The difference fails closed: such an origin matches no host (README).
        Assert.Null(UrlHost.HostWithPort($"https://{new string('\u00fc', 70)}.example:8443"));
        Assert.NotNull(UrlHost.HostWithPort($"https://{new string('\u00fc', 20)}.example:8443"));
    }

    [Theory]
    [InlineData("0", 0.0)]
    [InlineData("  12 ", 12.0)]
    [InlineData("", 0.0)]
    [InlineData("1e3", 1000.0)]
    [InlineData("0x10", 16.0)]
    [InlineData("0b11", 3.0)]
    [InlineData(".5", 0.5)]
    [InlineData("-1", -1.0)]
    [InlineData("Infinity", double.PositiveInfinity)]
    [InlineData("abc", double.NaN)]
    [InlineData("1,5", double.NaN)]
    [InlineData("1 2", double.NaN)]
    [InlineData("0x", double.NaN)]
    [InlineData("١", double.NaN)]
    public void ANumberIsReadAsJavaScriptReadsIt(string text, double number)
    {
        Assert.Equal(number, Js.ToNumber(text));
    }

    [Fact]
    public void TheQueryIsReadAsUrlSearchParamsReadsIt()
    {
        var pairs = HttpText.ParseQuery("a=1&&b&c=%C3%BC+x&d=%zz&e=%E2%82&=v&a=2");
        Assert.Equal(
            [("a", "1"), ("b", ""), ("c", "ü x"), ("d", "%zz"), ("e", "�"), ("", "v"), ("a", "2")],
            pairs.Select(p => (p.Key, p.Value)));
    }

    [Theory]
    [InlineData(0L, "1970-01-01T00:00:00.000Z")]
    [InlineData(1_764_579_661_123L, "2025-12-01T09:01:01.123Z")]
    [InlineData(-1L, "1969-12-31T23:59:59.999Z")]
    public void ATimeIsWrittenAsToIsoStringWritesIt(long ms, string iso)
    {
        Assert.Equal(iso, HttpText.IsoTime(ms));
        Assert.Equal(iso[..10], HttpText.IsoDay(ms));
    }
}
