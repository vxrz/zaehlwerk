using Xunit;
using Zaehlwerk.Internal;
using Zaehlwerk.Internal.Query;

namespace Zaehlwerk.Tests;

public class QueryTests
{
    private const long Dec1 = 1_796_083_200_000; // 2026-12-01T00:00:00Z
    private const long Hour = 3_600_000;
    private const string Actor = "admin@invented.example";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static IEnumerable<object[]> Backends => TestDb.BackendData;

    private sealed class Clock
    {
        public long Ms { get; set; } = Dec1 + (10 * Hour);
    }

    private static ZaehlwerkOptions Options(TestDb db, Clock clock, string profile = "product", Action<ZaehlwerkOptions>? tweak = null)
    {
        var o = new ZaehlwerkOptions
        {
            Profile = profile,
            App = "steward",
            Database = db.Options,
            Now = () => clock.Ms,
            Jobs = JobsMode.Manual,
            Identify = profile == "public-site" ? null : r => r as string,
            OnWarning = _ => { },
        };
        tweak?.Invoke(o);
        return o;
    }

    private static Task<RecordResult> View(ZaehlwerkService zw, string route, string user, long at) =>
        zw.RecordAsync(
            new RecordRequest
            {
                Method = "GET",
                Route = route,
                Status = 200,
                ContentType = "text/html",
                Headers = new Dictionary<string, string> { ["user-agent"] = "Mozilla/5.0 (X11; Linux x86_64)" },
                RemoteAddress = "198.51.100.7",
                Request = user,
                At = at,
            },
            Ct);

    /// <summary>Six people on /monitors and two on /settings/roles on 1 December, then the jobs on the 2nd.</summary>
    private static async Task SeedAsync(ZaehlwerkService zw, Clock clock)
    {
        for (var i = 1; i <= 6; i++)
        {
            await View(zw, "/monitors", $"u{i}", Dec1 + (10 * Hour));
        }
        await View(zw, "/settings/roles", "u1", Dec1 + (11 * Hour));
        await View(zw, "/settings/roles", "u2", Dec1 + (11 * Hour));
        clock.Ms = Dec1 + (24 * Hour) + (10 * 60_000);
        await zw.RunJobsAsync(clock.Ms, Ct);
        clock.Ms = Dec1 + (33 * Hour);
    }

    private static object? Tree(string json) => JsonTree.Parse(json);

    private static Task<List<Dictionary<string, object?>>> LogAsync(TestDb db) =>
        db.AllAsync("SELECT at, app, actor, action, question, outcome FROM zw_access_log ORDER BY id");

    public static TheoryData<string, string, string> Refusals => new()
    {
        { "[]", "invalid_question", "metrics must be a non-empty list" },
        { """{"metrics":["clicks"],"period":{"from":"2026-12-01","to":"2026-12-01"}}""", "invalid_question", "unknown metric \"clicks\"" },
        { """{"metrics":["events"],"period":{"from":"2026-02-30","to":"2026-03-01"}}""", "invalid_question", "period.from must be a date on or before period.to" },
        { """{"metrics":["events"],"period":{"from":"2026-12-01"}}""", "invalid_question", "period needs from and to as YYYY-MM-DD" },
        { """{"metrics":["events"],"period":{"from":"2026-12-01","to":"2026-12-01"},"granularity":null}""", "invalid_question", "granularity must be hour or day" },
        { """{"metrics":["events"],"dimensions":["prop.secret"],"period":{"from":"2026-12-01","to":"2026-12-01"}}""", "not_allowed_by_profile", "prop.secret is not an allow-listed prop" },
        { """{"metrics":["events"],"filters":{"country":["DE"],"2":["x"]},"period":{"from":"2026-12-01","to":"2026-12-01"}}""", "invalid_question", "unknown dimension 2" },
    };

    [Theory]
    [MemberData(nameof(Refusals))]
    public async Task ARefusalHasTheCodeAndMessageOfTheTypeScriptPlanner(string question, string code, string detail)
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        var got = await zw.AskTreeAsync(Actor, Tree(question), Ct);
        Assert.Equal(new Refusal(code, detail), got);
        await zw.IdleAsync();
        var row = Assert.Single(await LogAsync(db));
        Assert.Equal(code, row["outcome"]);
        Assert.Equal("stats", row["action"]);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task EveryQuestionIsLoggedWithItsShapeAndNeverItsAnswer(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await SeedAsync(zw, clock);
        var answer = await zw.AskAsync(Actor, new Question
        {
            Metrics = ["events", "visitors"],
            Dimensions = ["route"],
            Granularity = "day",
            Period = new QuestionPeriod("2026-12-01", "2026-12-01"),
            Filters = [new("route", ["/monitors"])],
        }, Ct);
        var refusal = await zw.AskTreeAsync(Actor, Tree("""{"metrics":["clicks"],"period":{"from":"2026-12-01","to":"2026-12-01"}}"""), Ct);

        Assert.IsType<Answer>(answer);
        Assert.Equal("invalid_question", Assert.IsType<Refusal>(refusal).Error);
        await zw.IdleAsync();
        var log = await LogAsync(db);
        Assert.Equal(["answered", "invalid_question"], log.Select(r => (string)r["outcome"]!));
        Assert.Equal(
            """{"metrics":["events","visitors"],"dimensions":["route"],"filters":{"route":["/monitors"]},"period":{"from":"2026-12-01","to":"2026-12-01"},"granularity":"day"}""",
            log[0]["question"]);
        Assert.Equal("""{"metrics":["clicks"],"period":{"from":"2026-12-01","to":"2026-12-01"}}""", log[1]["question"]);
        Assert.All(log, r =>
        {
            Assert.Equal(clock.Ms, Convert.ToInt64(r["at"], System.Globalization.CultureInfo.InvariantCulture));
            Assert.Equal("steward", r["app"]);
            Assert.Equal(Actor, r["actor"]);
            Assert.DoesNotContain("\"rows\"", (string)r["question"]!, StringComparison.Ordinal);
        });
    }

    [Fact]
    public async Task AnAnswerSuppressesCellsBelowKAndTheirComplement()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await SeedAsync(zw, clock);
        var got = Assert.IsType<Answer>(await zw.AskTreeAsync(Actor, Tree("""{"metrics":["events","visitors"],"dimensions":["route"],"period":{"from":"2026-12-01","to":"2026-12-01"}}"""), Ct));
        Assert.Equal(
            """{"profile":"product","suppressed_rows":"show","k":5,"rows":[{"route":"/monitors","events":null,"visitors":null},{"route":"/settings/roles","events":null,"visitors":null}],"suppressed":[{"cell":{"route":"/monitors"},"reason":"complementary"},{"cell":{"route":"/settings/roles"},"reason":"below_k"}],"partial":[]}""",
            got.ToJson());
        Assert.Equal(2, got.Suppressed.Count);
    }

    [Fact]
    public async Task HideLeavesOutSuppressedRowsAndSaysNothingAboutThem()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock, "workforce"));
        await SeedAsync(zw, clock);
        var got = Assert.IsType<Answer>(await zw.AskTreeAsync(Actor, Tree("""{"metrics":["events"],"dimensions":["route"],"period":{"from":"2026-12-01","to":"2026-12-01"}}"""), Ct));
        Assert.Equal("hide", got.SuppressedRows);
        Assert.Empty(got.Rows);
        Assert.Empty(got.Suppressed);
        Assert.Empty(got.Partial);
    }

    [Fact]
    public async Task HoursAreAnsweredWithTheirBucketAndRefusedWhereTheProfileSaysDay()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        const string question = """{"metrics":["events"],"period":{"from":"2026-12-01","to":"2026-12-01"},"granularity":"hour"}""";
        await using (var zw = ZaehlwerkService.Create(Options(db, clock)))
        {
            await SeedAsync(zw, clock);
            var got = Assert.IsType<Answer>(await zw.AskTreeAsync(Actor, Tree(question), Ct));
            Assert.Equal(
                ["2026-12-01T10:00:00Z", "2026-12-01T11:00:00Z"],
                got.Rows.Select(r => (string)r["bucket"]!));
            // The hour of /settings/roles has two people; the day as a whole has six.
            Assert.Equal([6L, 2L], got.Rows.Select(r => (long?)r["events"]));
        }
        await using var db2 = await TestDb.OpenAsync("sqlite");
        await using var workforce = ZaehlwerkService.Create(Options(db2, clock, "workforce"));
        Assert.Equal(
            new Refusal("not_allowed_by_profile", "the profile answers per day at most"),
            await workforce.AskTreeAsync(Actor, Tree(question), Ct));
    }

    [Fact]
    public async Task OnAccessSeesTheLoggedEntryBeforeTheAnswer()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        var seen = new List<(AccessEntry Entry, int Rows)>();
        var watch = false;
        await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o => o.OnAccess = async e =>
        {
            if (watch)
            {
                seen.Add((e, (await LogAsync(db)).Count));
            }
        }));
        // The first question starts the once-a-minute overdue check; the second,
        // in the same minute, starts nothing that could share the connection.
        await zw.AskTreeAsync(Actor, Tree("{}"), Ct);
        await zw.IdleAsync();
        watch = true;
        await zw.AskTreeAsync(Actor, Tree("""{"metrics":["clicks"],"period":{"from":"2026-12-01","to":"2026-12-01"}}"""), Ct);
        var (entry, rows) = Assert.Single(seen);
        Assert.Equal(2, rows);
        Assert.Equal(new AccessEntry(clock.Ms, "steward", Actor, "stats", """{"metrics":["clicks"],"period":{"from":"2026-12-01","to":"2026-12-01"}}""", "invalid_question"), entry);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AnOnAccessThatThrowsStopsTheAnswerAfterTheLogIsWritten(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock();
        var fail = true;
        await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o => o.OnAccess = _ => fail ? throw new InvalidOperationException("audit sink is down") : Task.CompletedTask));
        await SeedAsync(zw, clock);
        const string question = """{"metrics":["events"],"period":{"from":"2026-12-01","to":"2026-12-01"}}""";
        var e = await Assert.ThrowsAsync<InvalidOperationException>(() => zw.AskTreeAsync(Actor, Tree(question), Ct));
        Assert.Equal("audit sink is down", e.Message);
        await zw.IdleAsync();
        Assert.Equal(["answered"], (await LogAsync(db)).Select(r => (string)r["outcome"]!));
        // The service is still usable: the failed question released its turn.
        fail = false;
        Assert.IsType<Answer>(await zw.AskTreeAsync(Actor, Tree(question), Ct));
        await zw.IdleAsync();
        Assert.Equal(2, (await LogAsync(db)).Count);
    }

    [Fact]
    public async Task AnEmptyActorIsRefusedBeforeAnythingIsLogged()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await Assert.ThrowsAsync<ArgumentException>(() => zw.AskTreeAsync("", Tree("{}"), Ct));
        await zw.IdleAsync();
        Assert.Empty(await LogAsync(db));
    }

    [Fact]
    public async Task APublicSiteKeepsNoAccessLogButStillCallsOnAccess()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        var calls = 0;
        await using var zw = ZaehlwerkService.Create(Options(db, clock, "public-site", o => o.OnAccess = _ =>
        {
            calls++;
            return Task.CompletedTask;
        }));
        Assert.IsType<Answer>(await zw.AskTreeAsync(Actor, Tree("""{"metrics":["events"],"period":{"from":"2026-12-01","to":"2026-12-01"}}"""), Ct));
        await zw.IdleAsync();
        Assert.Empty(await LogAsync(db));
        Assert.Equal(1, calls);
    }

    [Fact]
    public async Task AReadOfTheAccessLogIsLoggedToo()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        await zw.LogReadAsync(Actor, new JObject { ["limit"] = 50.0 }, ct: Ct);
        await zw.IdleAsync();
        var row = Assert.Single(await LogAsync(db));
        Assert.Equal("access_log", row["action"]);
        Assert.Equal("""{"limit":50}""", row["question"]);
        Assert.Equal("answered", row["outcome"]);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task APropWithALoneSurrogateIsStoredRolledUpAndAnsweredAsTypeScriptDoes(string backend)
    {
        // JSON.stringify writes a lone surrogate as an escape; JSON.parse reads it back as one code unit.
        await using var db = await TestDb.OpenAsync(backend);
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock, tweak: o =>
            o.Props = new Dictionary<string, IReadOnlyList<string>> { ["report.exported"] = ["format"] }));
        for (var i = 1; i <= 5; i++)
        {
            await zw.TrackAsync("report.exported", new Dictionary<string, object?> { ["format"] = "\uD800" }, new RequestContext { Request = $"u{i}", RemoteAddress = "198.51.100.7" }, Ct);
        }
        await zw.IdleAsync();
        Assert.All(await db.AllAsync("SELECT props FROM zw_events"), r => Assert.Equal("""{"format":"\ud800"}""", r["props"]));
        clock.Ms = Dec1 + (24 * Hour) + (10 * 60_000);
        await zw.RunJobsAsync(clock.Ms, Ct);
        clock.Ms = Dec1 + (33 * Hour);
        var got = Assert.IsType<Answer>(await zw.AskTreeAsync(Actor, Tree("""{"metrics":["events","visitors"],"dimensions":["prop.format"],"filters":{"prop.format":["\ud800"]},"period":{"from":"2026-12-01","to":"2026-12-01"}}"""), Ct));
        Assert.Equal(
            """{"profile":"product","suppressed_rows":"show","k":5,"rows":[{"prop.format":"\ud800","events":5,"visitors":5}],"suppressed":[],"partial":[]}""",
            got.ToJson());
        await zw.IdleAsync();
        Assert.Equal(
            """{"metrics":["events","visitors"],"dimensions":["prop.format"],"filters":{"prop.format":["\ud800"]},"period":{"from":"2026-12-01","to":"2026-12-01"}}""",
            (await LogAsync(db))[0]["question"]);
    }

    [Fact]
    public async Task ADeepQuestionIsLoggedWholeAndOneTooDeepToWriteIsLoggedAsNull()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock));
        // JSON.parse has no depth limit; System.Text.Json stops at 64.
        var deep = new string('[', 1000) + new string(']', 1000);
        var text = """{"metrics":["\ud800"],"x":""" + deep + ""","period":{"from":"2026-12-01","to":"2026-12-01"}}""";
        Assert.Equal(new Refusal("invalid_question", "unknown metric \"\\ud800\""), await zw.AskTreeAsync(Actor, Tree(text), Ct));
        // Deeper than the stack allows: JSON.stringify throws a RangeError and the shape is null.
        object? tree = null;
        for (var i = 0; i < 1_000_000; i++)
        {
            tree = new List<object?> { tree };
        }
        Assert.IsType<Refusal>(await zw.AskTreeAsync(Actor, new JObject { ["metrics"] = new List<object?> { "clicks" }, ["x"] = tree }, Ct));
        // Where the planner itself writes the value (`unknown metric ${JSON.stringify(m)}`),
        // the error propagates before anything is logged, as the RangeError does in TypeScript.
        await Assert.ThrowsAsync<InsufficientExecutionStackException>(() => zw.AskTreeAsync(Actor, new JObject { ["metrics"] = new List<object?> { tree } }, Ct));
        await zw.IdleAsync();
        Assert.Equal([text, "null"], (await LogAsync(db)).Select(r => (string)r["question"]!));
    }

    [Fact]
    public async Task ATypedQuestionKeepsTheOrderOfItsFilters()
    {
        await using var db = await TestDb.OpenAsync("sqlite");
        var clock = new Clock();
        await using var zw = ZaehlwerkService.Create(Options(db, clock, "workforce"));
        Question Ask(params (string Dim, string Value)[] filters) => new()
        {
            Metrics = ["events"],
            Period = new QuestionPeriod("2026-12-01", "2026-12-01"),
            Filters = [.. filters.Select(f => new KeyValuePair<string, IReadOnlyList<string>>(f.Dim, [f.Value]))],
        };
        Assert.Equal("not_allowed_by_profile", Assert.IsType<Refusal>(await zw.AskAsync(Actor, Ask(("country", "DE"), ("zzz", "a")), Ct)).Error);
        Assert.Equal("invalid_question", Assert.IsType<Refusal>(await zw.AskAsync(Actor, Ask(("zzz", "a"), ("country", "DE")), Ct)).Error);
        Assert.Equal("invalid_question", Assert.IsType<Refusal>(await zw.AskAsync(Actor, Ask(("country", "DE"), ("2", "a")), Ct)).Error);
        await zw.IdleAsync();
        Assert.Equal(
            """{"metrics":["events"],"filters":{"2":["a"],"country":["DE"]},"period":{"from":"2026-12-01","to":"2026-12-01"}}""",
            (await LogAsync(db))[2]["question"]);
    }

    [Fact]
    public void JsonTreeReadsJsonAsJavaScriptDoes()
    {
        Assert.Equal("\uD800x\uDC00", JsonTree.Parse("\"\\ud800x\\uDC00\""));
        Assert.Equal("""{"b":2,"a":1}""", Js.Stringify(JsonTree.Parse("""{"b":0,"a":1,"b":2}""")));
        Assert.Equal("[1e+300,0,0.1,null]", Js.Stringify(JsonTree.Parse(" [ 1E300 , -0, 0.1 ,null ] ")));
        Assert.Equal(double.PositiveInfinity, JsonTree.Parse("1e400"));
        var deep = new string('[', 200_000) + new string(']', 200_000);
        Assert.IsType<List<object?>>(JsonTree.Parse(deep));
        foreach (var bad in new[] { "", "01", "1.", "[1,]", "{\"a\":1,}", "\"\t\"", "\"\\x\"", "\"\\u12\"", "[1] x", "\uFEFF1", "'a'", "nul" })
        {
            Assert.Throws<System.Text.Json.JsonException>(() => JsonTree.Parse(bad));
        }
    }

    [Fact]
    public void MembersCompareByTheirUtf8Bytes()
    {
        // U+FF5E is EF BD 9E, U+1F600 is F0 9F 98 80: UTF-16 order is the other way round.
        Assert.True(Suppression.CompareMembers(["/ties/～"], ["/ties/😀"]) < 0);
        Assert.True(string.CompareOrdinal("/ties/～", "/ties/😀") > 0);
    }

    [Fact]
    public void ACellWithoutAPersonIsNeverBelowKAndIsPickedLast()
    {
        var cells = new List<Cell>
        {
            new(["a"], 1, 1),
            new(["b"], 0, 1),
            new(["c"], 9, 9),
        };
        var hidden = Suppression.Suppress(cells, 5, exempt: new HashSet<int> { 1 });
        Assert.Equal(Reasons.BelowK, hidden[0]);
        Assert.False(hidden.ContainsKey(1));
        Assert.Equal(Reasons.Complementary, hidden[2]);
    }
}
