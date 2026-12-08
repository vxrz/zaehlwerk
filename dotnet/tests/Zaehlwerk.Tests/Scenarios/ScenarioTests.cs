using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests.Scenarios;

/// <summary>
/// Runs every file of spec/scenarios on every backend, for each of its
/// profiles. Scenarios that need queries or the HTTP handler are on
/// <see cref="Pending"/> with the issue that ports the feature. A pending
/// scenario still runs: every step before the pinned one is checked in full,
/// a failure before it fails the run, and a scenario that passes completely
/// fails the run until it is taken off the list.
/// </summary>
public class ScenarioTests
{
    /// <summary>A scenario file that waits for a feature: the 1-based step it stops at, the issue and why.</summary>
    internal sealed record PendingScenario(int Step, int Issue, string Why);

    private const int Queries = 166;
    private const int Http = 167;

    // The pinned step is the first one that needs an unported feature: the
    // first query step (#166), or the meta check and the collector (#167).
    // Z13 stops at the check of the meta endpoint, after the request that
    // finds day close overdue has run.
    internal static readonly IReadOnlyDictionary<string, PendingScenario> Pending = new Dictionary<string, PendingScenario>(StringComparer.Ordinal)
    {
        ["Z01-same-events.product.yaml"] = new(11, Queries, "query"),
        ["Z01-same-events.workforce.yaml"] = new(11, Queries, "query"),
        ["Z04-hourly-question.product.yaml"] = new(5, Queries, "query"),
        ["Z04-hourly-question.workforce.yaml"] = new(5, Queries, "query"),
        ["Z05-k-anonymity.product.yaml"] = new(7, Queries, "query"),
        ["Z05-k-anonymity.workforce.yaml"] = new(7, Queries, "query"),
        ["Z05-kind.product.yaml"] = new(7, Queries, "query"),
        ["Z05-kind.workforce.yaml"] = new(7, Queries, "query"),
        ["Z05-module.yaml"] = new(7, Queries, "query"),
        ["Z05-tie-break.product.yaml"] = new(7, Queries, "query"),
        ["Z05-tie-break.workforce.yaml"] = new(7, Queries, "query"),
        ["Z06-visitor-days.workforce.yaml"] = new(7, Queries, "query"),
        ["Z06-visitor-days.yaml"] = new(6, Queries, "query"),
        ["Z07-day-close.product.yaml"] = new(5, Queries, "query"),
        ["Z07-day-close.workforce.yaml"] = new(8, Queries, "query"),
        ["Z10-collector.workforce.yaml"] = new(1, Http, "collect"),
        ["Z11-views-none.yaml"] = new(4, Http, "collect"),
        ["Z13-day-close-overdue.yaml"] = new(4, Http, "meta endpoint"),
        ["Z14-no-browser-time.yaml"] = new(1, Http, "collect"),
        ["Z15-no-person.product.yaml"] = new(8, Queries, "query"),
        ["Z15-no-person.yaml"] = new(8, Queries, "query"),
        ["Z16-custom-profile.yaml"] = new(6, Queries, "query"),
    };

    private static string ScenarioDir => Path.Combine(TestSupport.RepoDir(), "spec", "scenarios");

    public static IEnumerable<string> Files =>
        Directory.GetFiles(ScenarioDir, "Z*.yaml").Select(Path.GetFileName).OfType<string>().Order(StringComparer.Ordinal);

    public static IEnumerable<object[]> Supported =>
        Files.Where(f => !Pending.ContainsKey(f)).SelectMany(f => TestDb.Backends.Select(b => new object[] { f, b }));

    public static IEnumerable<object[]> PendingCases =>
        Files.Where(Pending.ContainsKey).SelectMany(f => TestDb.Backends.Select(b => new object[] { f, b }));

    private static JObject Load(string file) => YamlTree.Load(File.ReadAllText(Path.Combine(ScenarioDir, file)));

    [Theory]
    [MemberData(nameof(Supported))]
    public async Task ScenarioPasses(string file, string backend)
    {
        var scenario = Load(file);
        foreach (var profile in ScenarioRunner.ProfilesOf(scenario))
        {
            await using var db = await TestDb.OpenAsync(backend);
            var checks = await new ScenarioRunner(scenario, profile, db).RunAsync(TestContext.Current.CancellationToken);
            Assert.True(checks > 0);
        }
    }

    [Theory]
    [MemberData(nameof(PendingCases))]
    public async Task PendingScenarioPassesUpToItsPinnedStep(string file, string backend)
    {
        var scenario = Load(file);
        var pending = Pending[file];
        foreach (var profile in ScenarioRunner.ProfilesOf(scenario))
        {
            await using var db = await TestDb.OpenAsync(backend);
            var runner = new ScenarioRunner(scenario, profile, db, pending.Step, pending.Why);
            var stop = await Assert.ThrowsAsync<ScenarioPending>(() => runner.RunAsync(TestContext.Current.CancellationToken));
            Assert.Equal(pending.Step, stop.Step);
        }
    }

    [Fact]
    public void EveryPendingScenarioExistsAndNamesAnIssue()
    {
        var files = Files.ToHashSet(StringComparer.Ordinal);
        foreach (var (file, p) in Pending)
        {
            Assert.Contains(file, files);
            Assert.Contains(p.Issue, new[] { Queries, Http });
            Assert.True(p.Step >= 1);
        }
    }

    [Fact]
    public void NoPendingScenarioHidesAnEarlierUnportedStep()
    {
        // Every step before the pinned one is an action the runner supports,
        // and the pinned step is the first that needs the feature of its issue.
        foreach (var (file, p) in Pending)
        {
            var steps = ((List<object?>)Load(file)["steps"]!).Cast<JObject>().ToList();
            Assert.True(p.Step <= steps.Count, file);
            for (var i = 0; i < p.Step - 1; i++)
            {
                Assert.False(NeedsQueries(steps[i]) || NeedsHttp(steps[i]), $"{file} step {i + 1}");
            }
            var pinned = steps[p.Step - 1];
            Assert.True(p.Issue == Queries ? NeedsQueries(pinned) : NeedsHttp(pinned), $"{file} step {p.Step} needs issue {p.Issue}");
        }
    }

    private static bool NeedsQueries(JObject step) => step.Has("query");

    private static bool NeedsHttp(JObject step) => step.Has("collect") || (step["expect"] is JObject e && e.Has("meta"));

    [Fact]
    public void TheSupportedScenariosAreTheOnesThatNeedNoQueriesAndNoHttp()
    {
        var supported = Files.Where(f => !Pending.ContainsKey(f)).ToList();
        Assert.Equal(
            ["Z02-route-template.yaml", "Z03-workforce-scan.yaml", "Z08-rollup-repeat.yaml", "Z09-props-allow-list.yaml", "Z11-views.yaml", "Z12-config-refused.public-site.yaml", "Z12-config-refused.workforce.yaml"],
            supported);
    }
}
