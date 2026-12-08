using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

/// <summary>
/// The jobs give the rows the TypeScript SDK's jobs give. <c>Fixtures/ts_jobs.json</c>
/// was produced by the TypeScript SDK (<c>Fixtures/gen-ts-jobs.test.ts</c>, run by
/// <c>Fixtures/regen-ts-jobs.sh</c>): it replays one list of events and job runs and
/// records the tables after every run. Here the same events go through the C# SDK
/// on every backend and each table must match. <c>rollup_day</c> has hundreds of
/// rows per day, so the fixture keeps rows in full only for the <c>workforce</c> case;
/// for the others it keeps, per table and run, the row count and the SHA-256 of the
/// rows as compact JSON (arrays in column order, in SQLite's order: NULL, numbers,
/// then text by its UTF-8 bytes).
/// </summary>
public class JobsParityTests
{
    private const string UaDesktop = "Mozilla/5.0 (X11; Linux x86_64) ZwConformance/1.0";
    private const string UaMobile = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly JObject Fixture = (JObject)JsonTree.Parse(File.ReadAllText(Path.Combine(TestSupport.RepoDir(), "dotnet", "tests", "Zaehlwerk.Tests", "Fixtures", "ts_jobs.json")))!;

    public static IEnumerable<object[]> Cases =>
        ((List<object?>)Fixture["cases"]!).Cast<JObject>()
            .SelectMany(c => TestDb.Backends.Select(b => new object[] { (string)c["label"]!, b }));

    private static long Ms(string iso) => DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal).ToUnixTimeMilliseconds();

    private sealed class Clock(long ms)
    {
        public long Ms { get; set; } = ms;
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task TheJobsGiveTheRowsOfTheTypeScriptSdk(string label, string backend)
    {
        var @case = ((List<object?>)Fixture["cases"]!).Cast<JObject>().Single(c => (string)c["label"]! == label);
        var columns = (JObject)Fixture["columns"]!;
        var events = ((List<object?>)Fixture["events"]!).Cast<JObject>().ToList();
        var profile = (string)@case["profile"]!;
        var clock = new Clock(Ms((string)events[0]["at"]!));
        var props = (JObject)@case["props"]!;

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
        if (profile != "public-site")
        {
            options.Identify = r => r as string;
        }
        if (@case["country"] is true)
        {
            options.Country = _ => "DE";
        }

        var timeline = events.Select(e => (At: Ms((string)e["at"]!), Event: (JObject?)e, Run: (string?)null))
            .Concat(((List<object?>)Fixture["runs"]!).Cast<string>().Select(r => (At: Ms(r), Event: (JObject?)null, Run: (string?)r)))
            .OrderBy(i => i.At).ThenBy(i => i.Run is null ? 0 : 1)
            .ToList();
        var steps = ((List<object?>)@case["steps"]!).Cast<JObject>().ToList();
        var step = 0;
        await using var zw = ZaehlwerkService.Create(options);
        foreach (var (at, e, run) in timeline)
        {
            clock.Ms = at;
            if (run is not null)
            {
                await zw.RunJobsAsync(at, Ct);
                await zw.IdleAsync();
                var want = steps[step];
                Assert.Equal(run, (string)want["run"]!);
                foreach (var (table, cols) in new[]
                {
                    ("rollup_hour", (string)columns["rollup_hour"]!),
                    ("rollup_day", (string)columns["rollup_day"]!),
                    ("events", "ts, kind, name, CASE WHEN visitor IS NULL THEN 0 ELSE 1 END AS hashed"),
                    ("salt", "day"),
                })
                {
                    Check(table, run, await RowsAsync(db, table, cols), want[table]);
                }
                step++;
                continue;
            }
            await Send(zw, e!, at);
            await zw.IdleAsync();
        }
        Assert.Equal(steps.Count, step);
    }

    private static async Task Send(ZaehlwerkService zw, JObject e, long at)
    {
        var context = new RequestContext
        {
            Headers = new Dictionary<string, string>
            {
                ["user-agent"] = e["mobile"] is true ? UaMobile : UaDesktop,
                ["referer"] = e["referrer"] as string ?? string.Empty,
            }.Where(h => h.Value.Length > 0).ToDictionary(h => h.Key, h => h.Value),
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

    /// <summary>The rows of a table as arrays of NULL, number or text, in SQLite's order.</summary>
    private static async Task<List<List<object?>>> RowsAsync(TestDb db, string table, string columns)
    {
        var rows = (await db.AllAsync($"SELECT {columns} FROM zw_{table}"))
            .Select(r => r.Values.Select(v => v switch
            {
                null => null,
                string s => s,
                _ => (object)System.Convert.ToDouble(v, CultureInfo.InvariantCulture),
            }).ToList())
            .ToList();
        rows.Sort(CompareRows);
        return rows;
    }

    private static int CompareRows(List<object?> a, List<object?> b)
    {
        for (var i = 0; i < Math.Min(a.Count, b.Count); i++)
        {
            var c = CompareValues(a[i], b[i]);
            if (c != 0)
            {
                return c;
            }
        }
        return a.Count.CompareTo(b.Count);
    }

    private static int CompareValues(object? a, object? b) => (a, b) switch
    {
        (null, null) => 0,
        (null, _) => -1,
        (_, null) => 1,
        (double x, double y) => x.CompareTo(y),
        (double, _) => -1,
        (_, double) => 1,
        _ => Encoding.UTF8.GetBytes((string)a!).AsSpan().SequenceCompareTo(Encoding.UTF8.GetBytes((string)b!)),
    };

    /// <summary>Compares one table after one run: rows in full, or their count and digest.</summary>
    private static void Check(string table, string run, List<List<object?>> got, object? want)
    {
        var text = Js.Stringify(got.Select(r => (object?)r).ToList());
        if (want is List<object?> rows)
        {
            Assert.True(text == Js.Stringify(rows), $"{table} after the run at {run}: expected {Js.Stringify(rows)[..Math.Min(2000, Js.Stringify(rows).Length)]}; C# has {got.Count} rows: {text[..Math.Min(2000, text.Length)]}");
            return;
        }
        var digest = (JObject)want!;
        var sha = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
        Assert.True(
            (double)got.Count == (double)digest["count"]! && sha == (string)digest["sha256"]!,
            $"{table} after the run at {run}: expected {Js.Stringify(digest)}; C# has {got.Count} rows with sha256 {sha}: {text[..Math.Min(2000, text.Length)]}");
    }
}
