using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

/// <summary>
/// The HTTP handler answers as the TypeScript SDK's does. <c>Fixtures/ts_http.json</c>
/// was produced by the TypeScript SDK (<c>gen-ts-http.test.ts</c>, run by
/// <c>regen-ts-http.sh</c>) and is a byte-identical copy of the Python port's
/// <c>python/tests/fixtures/ts_http.json</c>: 16 events, a job run, then about 220
/// requests to the handler for three configurations (the whole API with every
/// refusal, the dashboard's files with their caching, and the collector's origins,
/// media types, sizes, bodies, route templates and rate limits). Here the same events
/// and requests go through <see cref="ZaehlwerkService.HandleAsync"/> on every
/// backend, and status, headers and body of every answer must be the same.
/// The requests carry a <c>Host</c> header because the TypeScript handler's request
/// URL has the same host; <c>HandleAsync</c> has no URL and reads the header.
/// </summary>
public class HttpParityTests
{
    private const string Ua = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0";
    private const string UaMobile = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148";

    private static readonly JObject Fixture = (JObject)JsonTree.Parse(
        File.ReadAllText(Path.Combine(TestSupport.RepoDir(), "dotnet", "tests", "Zaehlwerk.Tests", "Fixtures", "ts_http.json")))!;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static IEnumerable<object[]> Cases =>
        ((List<object?>)Fixture["cases"]!).Cast<JObject>()
            .SelectMany(c => TestDb.Backends.Select(b => new object[] { (string)c["label"]!, b }));

    private static long Ms(string iso) => DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal).ToUnixTimeMilliseconds();

    private sealed class Clock(long ms)
    {
        public long Ms { get; set; } = ms;
    }

    private static List<string> Strings(object? list) => [.. ((List<object?>)list!).Cast<string>()];

    private static ZaehlwerkOptions Config(JObject @case, TestDb db, Clock clock)
    {
        var profile = (string)@case["profile"]!;
        var config = (JObject)@case["config"]!;
        var options = new ZaehlwerkOptions
        {
            Profile = profile,
            Database = db.Options,
            App = "steward",
            Jobs = JobsMode.Manual,
            Props = new Dictionary<string, IReadOnlyList<string>> { ["report.exported"] = ["format"] },
            EventsWithoutPerson = [],
            Authorize = (r, action) => ValueTask.FromResult(((r as HttpRequest)?.Header("x-rights") ?? string.Empty).Split(',').Contains(action.ToString().ToLowerInvariant())),
            Now = () => clock.Ms,
            OnWarning = _ => { },
        };
        if (profile != "public-site")
        {
            options.Identify = r => r is HttpRequest h ? h.Header("x-user") : r as string;
        }
        foreach (var key in config.Keys)
        {
            switch (key)
            {
                case "trustProxy":
                    options.TrustProxy = config[key] is double hops
                        ? TrustProxyOptions.FromHops((int)hops)
                        : TrustProxyOptions.FromAddresses(Strings(config[key]));
                    break;
                case "maxPeriodDays": options.MaxPeriodDays = (int)(double)config[key]!; break;
                case "basePath": options.BasePath = (string)config[key]!; break;
                case "modules": options.Modules = new ModulesOptions { Depth = (int)(double)((JObject)config[key]!)["depth"]! }; break;
                case "dashboard": options.Dashboard = Dashboard((JObject)config[key]!); break;
                case "collector": options.Collector = Collector(config[key]); break;
                default: throw new InvalidDataException($"the test does not know the setting {key}");
            }
        }
        return options;
    }

    private static DashboardOptions Dashboard(JObject d) => new()
    {
        Title = d["title"] as string,
        Locale = d["locale"] as string == "de" ? Locale.De : Locale.En,
        Theme = d["theme"] is JObject theme ? theme.Keys.ToDictionary(k => k, k => (string)theme[k]!, StringComparer.Ordinal) : null,
    };

    private static CollectorOptions Collector(object? value)
    {
        var options = new CollectorOptions();
        if (value is not JObject c)
        {
            return options;
        }
        foreach (var key in c.Keys)
        {
            switch (key)
            {
                case "routes": options.Routes = Strings(c[key]); break;
                case "origins": options.Origins = Strings(c[key]); break;
                case "bodyLimit": options.BodyLimit = (int)(double)c[key]!; break;
                case "rateLimit": options.RateLimit = (int)(double)c[key]!; break;
                case "rateLimitPerAddress": options.RateLimitPerAddress = (int)(double)c[key]!; break;
                case "rateLimitKey":
                    options.RateLimitKey = r =>
                    {
                        var value = (r as HttpRequest)?.Header("x-session");
                        return value == "boom" ? throw new InvalidOperationException("invented") : ValueTask.FromResult(value);
                    };
                    break;
                default: throw new InvalidDataException($"the test does not know collector.{key}");
            }
        }
        return options;
    }

    private static async Task SeedAsync(ZaehlwerkService zw, Clock clock)
    {
        foreach (var e in ((List<object?>)Fixture["events"]!).Cast<JObject>())
        {
            clock.Ms = Ms((string)e["at"]!);
            var context = new RequestContext
            {
                Headers = new Dictionary<string, string> { ["user-agent"] = e["mobile"] is true ? UaMobile : Ua },
                RemoteAddress = "198.51.100.7",
                Request = (string)e["user"]!,
            };
            if (e["route"] is string route)
            {
                await zw.RecordAsync(
                    new RecordRequest
                    {
                        Method = "GET",
                        Route = route,
                        Status = 200,
                        ContentType = "text/html",
                        Headers = context.Headers,
                        RemoteAddress = context.RemoteAddress,
                        Request = context.Request,
                        At = clock.Ms,
                    },
                    Ct);
            }
            else
            {
                await zw.TrackAsync((string)e["name"]!, new Dictionary<string, object?> { ["format"] = "pdf" }, context, Ct);
            }
            await zw.IdleAsync();
        }
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task TheAnswersAreTheTypeScriptHandlers(string label, string backend)
    {
        var @case = ((List<object?>)Fixture["cases"]!).Cast<JObject>().Single(c => (string)c["label"]! == label);
        var now = (string)Fixture["now"]!;
        var requestHeaders = (List<object?>)Fixture["request_headers"]!;
        var responseHeaders = (List<object?>)Fixture["response_headers"]!;
        var bodies = (List<object?>)Fixture["bodies"]!;
        var clock = new Clock(Ms((string)((JObject)((List<object?>)Fixture["events"]!)[0]!)["at"]!));

        await using var db = await TestDb.OpenAsync(backend);
        await using var zw = ZaehlwerkService.Create(Config(@case, db, clock));
        await SeedAsync(zw, clock);
        clock.Ms = Ms("2026-12-03T00:10:00Z");
        await zw.RunJobsAsync(clock.Ms, Ct);
        var checks = 0;
        var requests = ((List<object?>)@case["requests"]!).Cast<JObject>().ToList();
        for (var i = 0; i < requests.Count; i++)
        {
            var r = requests[i];
            var at = Ms(r["at"] as string ?? now);
            if (at != clock.Ms)
            {
                // As in the generator: let the overdue day close finish.
                clock.Ms = at;
                await zw.RecordAsync(new RecordRequest { Method = "POST", Route = "/prime", Status = 200 }, Ct);
                await zw.IdleAsync();
            }
            if (r["op"] as string == "jobs")
            {
                await zw.RunJobsAsync(clock.Ms, Ct);
                continue;
            }
            var method = (string)r["m"]!;
            var headers = r["h"] is double h
                ? ((List<object?>)requestHeaders[(int)h]!).Cast<List<object?>>().Select(p => new KeyValuePair<string, string>((string)p[0]!, (string)p[1]!)).ToList()
                : [];
            var body = method == "POST" && r["b"] is string text ? Encoding.UTF8.GetBytes(text) : [];
            var res = await zw.HandleAsync(
                new HttpRequest
                {
                    Method = method,
                    Path = (string)r["p"]!,
                    Query = r["q"] as string,
                    Headers = headers,
                    Body = new MemoryStream(body),
                },
                new HandlerContext { RemoteAddress = r["r"] as string },
                Ct);
            var where = $"request {i + 1}: {method} {r["p"]}?{r["q"]}";
            Assert.True((int)(double)r["s"]! == res.Status, $"{where}: status {res.Status}, expected {r["s"]}");
            var want = (JObject)responseHeaders[(int)(double)r["rh"]!]!;
            var got = new JObject();
            foreach (var header in res.Headers)
            {
                Assert.True(!got.Has(header.Key), $"{where}: {header.Key} is set twice");
                got[header.Key] = header.Value;
            }
            Assert.True(
                Js.CanonicalJson(want) == Js.CanonicalJson(got),
                $"{where}: headers {Js.CanonicalJson(got)}, expected {Js.CanonicalJson(want)}");
            if (r["sha256"] is string sha)
            {
                Assert.True(sha == Convert.ToHexStringLower(SHA256.HashData(res.Body)), $"{where}: the bundle differs");
            }
            else
            {
                var text2 = r["o"] is double o ? (string)bodies[(int)o]! : string.Empty;
                Assert.True(text2 == Encoding.UTF8.GetString(res.Body), $"{where}: body {Encoding.UTF8.GetString(res.Body)}, expected {text2}");
            }
            checks++;
        }
        Assert.True(checks > 10);
    }
}
