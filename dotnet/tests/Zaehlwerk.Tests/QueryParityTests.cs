using System.Globalization;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

/// <summary>
/// The query layer gives the answers the TypeScript SDK gives. Two fixtures were
/// produced by the TypeScript SDK:
/// <list type="bullet">
/// <item><c>Fixtures/ts_query.json</c> (<c>gen-ts-query.test.ts</c>, run by
/// <c>regen-ts-query.sh</c>), a byte-identical copy of the Python port's fixture
/// (#191 unifies them): about 200 events over three days, one job run, then 31
/// questions for four configurations, with non-ASCII values and an exact tie that
/// UTF-8 and UTF-16 order break differently.</item>
/// <item><c>Fixtures/ts_query_order.json</c> (<c>gen-ts-query-order.test.ts</c>, run
/// by <c>regen-ts-query-order.sh</c>): questions kept as JSON text whose filters are
/// written out of order, so the first bad filter in JavaScript object order
/// (integer-like keys first) decides the refusal code and the logged shape.</item>
/// </list>
/// Here the same events go through the C# SDK on every backend; every answer must
/// be the same JSON, key order included, and so must the access log.
/// </summary>
public class QueryParityTests
{
    private const string UaDesktop = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0";
    private const string UaMobile = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148";
    private const string Actor = "admin@invented.example";

    private static readonly string[] FixtureFiles = ["ts_query.json", "ts_query_order.json"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly Dictionary<string, JObject> Fixtures = FixtureFiles.ToDictionary(
        f => f,
        f => (JObject)JsonTree.Parse(File.ReadAllText(Path.Combine(TestSupport.RepoDir(), "dotnet", "tests", "Zaehlwerk.Tests", "Fixtures", f)))!,
        StringComparer.Ordinal);

    public static IEnumerable<object[]> Cases =>
        FixtureFiles.SelectMany(f => ((List<object?>)Fixtures[f]["cases"]!).Cast<JObject>()
            .SelectMany(c => TestDb.Backends.Select(b => new object[] { f, (string)c["label"]!, b })));

    private static long Ms(string iso) => DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal).ToUnixTimeMilliseconds();

    private sealed class Clock(long ms)
    {
        public long Ms { get; set; } = ms;
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task TheAnswersAreTheTypeScriptSdks(string fixture, string label, string backend)
    {
        var data = Fixtures[fixture];
        var @case = ((List<object?>)data["cases"]!).Cast<JObject>().Single(c => (string)c["label"]! == label);
        var events = ((List<object?>)data["events"]!).Cast<JObject>().ToList();
        var profile = (string)@case["profile"]!;
        var clock = new Clock(Ms((string)events[0]["at"]!));
        var props = (JObject)data["props"]!;

        await using var db = await TestDb.OpenAsync(backend);
        var options = new ZaehlwerkOptions
        {
            Profile = profile,
            Database = db.Options,
            App = "steward",
            Jobs = JobsMode.Manual,
            Props = props.Keys.ToDictionary(k => k, k => (IReadOnlyList<string>)[.. ((List<object?>)props[k]!).Cast<string>()], StringComparer.Ordinal),
            Modules = new ModulesOptions { Depth = (int)(double)@case["depth"]! },
            EventsWithoutPerson = ["webhook.received"],
            OnWarning = _ => { },
            Now = () => clock.Ms,
        };
        if (@case["k"] is double k)
        {
            options.K = (int)k;
        }
        if (profile != "public-site")
        {
            options.Identify = r => r as string;
        }
        if (@case["country"] is true)
        {
            options.Country = ip => ip == "203.0.113.9" ? "AT" : "DE";
        }

        await using (var zw = ZaehlwerkService.Create(options))
        {
            foreach (var e in events)
            {
                clock.Ms = Ms((string)e["at"]!);
                await Send(zw, e, clock.Ms);
                await zw.IdleAsync();
            }
            clock.Ms = Ms((string)data["run"]!);
            await zw.RunJobsAsync(clock.Ms, Ct);
            await zw.IdleAsync();
            clock.Ms = Ms((string)data["asked"]!);
            var questions = (List<object?>)data["questions"]!;
            var answers = (List<object?>)@case["answers"]!;
            Assert.Equal(questions.Count, answers.Count);
            for (var i = 0; i < questions.Count; i++)
            {
                // A question kept as text is parsed here, in the order its keys were written.
                var question = questions[i] is string text ? JsonTree.Parse(text) : questions[i];
                var got = (await zw.AskTreeAsync(Actor, question, Ct)).ToJson();
                var want = Js.Stringify(answers[i]);
                Assert.True(want == got, $"question {i + 1} {Js.Stringify(question)}: expected {want}, got {got}");
            }
        }

        var log = await db.AllAsync("SELECT at, actor, action, question, outcome FROM zw_access_log ORDER BY id");
        Assert.Equal(((List<object?>)@case["outcomes"]!).Cast<string>(), log.Select(r => (string)r["outcome"]!));
        if (log.Count > 0)
        {
            Assert.Equal(((List<object?>)data["access_questions"]!).Cast<string>(), log.Select(r => (string)r["question"]!));
            Assert.All(log, r =>
            {
                Assert.Equal(clock.Ms, System.Convert.ToInt64(r["at"], CultureInfo.InvariantCulture));
                Assert.Equal(Actor, r["actor"]);
                Assert.Equal("stats", r["action"]);
            });
        }
    }

    private static async Task Send(ZaehlwerkService zw, JObject e, long at)
    {
        var headers = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["user-agent"] = e["mobile"] is true ? UaMobile : UaDesktop,
        };
        if (e["referrer"] is string referrer)
        {
            headers["referer"] = referrer;
        }
        var context = new RequestContext
        {
            Headers = headers,
            RemoteAddress = e["ip"] as string ?? "198.51.100.7",
            Request = e["user"] as string,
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
                    At = at,
                },
                Ct);
            return;
        }
        var props = e["props"] is JObject p ? p.Keys.ToDictionary(k => k, k => p[k], StringComparer.Ordinal) : null;
        await zw.TrackAsync((string)e["name"]!, props, context, Ct);
    }
}
