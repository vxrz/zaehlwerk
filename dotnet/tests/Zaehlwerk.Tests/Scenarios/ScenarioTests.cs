using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests.Scenarios;

/// <summary>
/// Runs every file of spec/scenarios on every backend, for each of its
/// profiles. Scenarios that need jobs, queries or the HTTP handler are on
/// <see cref="Pending"/> with the issue that ports the feature. A pending
/// scenario still runs: every step before the pinned one is checked in full,
/// a failure before it fails the run, and a scenario that passes completely
/// fails the run until it is taken off the list.
/// </summary>
public class ScenarioTests
{
    /// <summary>A scenario file that waits for a feature: the 1-based step it stops at, the issue and why.</summary>
    internal sealed record PendingScenario(int Step, int Issue, string Why);

    private const int Jobs = 165;
    private const int Queries = 166;
    private const int Http = 167;

    // The pinned step is the first one that needs an unported feature. Z06
    // under workforce is pinned at the check after the request that starts
    // day close on its own (step 3 is a request, step 4 expects its effect).
    internal static readonly IReadOnlyDictionary<string, PendingScenario> Pending = new Dictionary<string, PendingScenario>(StringComparer.Ordinal)
    {
        ["Z01-same-events.product.yaml"] = new(3, Jobs, "run rollup"),
        ["Z01-same-events.workforce.yaml"] = new(3, Jobs, "run rollup"),
        ["Z03-workforce-scan.yaml"] = new(5, Jobs, "run rollup"),
        ["Z04-hourly-question.product.yaml"] = new(3, Jobs, "run rollup"),
        ["Z04-hourly-question.workforce.yaml"] = new(3, Jobs, "run rollup"),
        ["Z05-k-anonymity.product.yaml"] = new(5, Jobs, "run rollup"),
        ["Z05-k-anonymity.workforce.yaml"] = new(5, Jobs, "run rollup"),
        ["Z05-kind.product.yaml"] = new(5, Jobs, "run rollup"),
        ["Z05-kind.workforce.yaml"] = new(5, Jobs, "run rollup"),
        ["Z05-module.yaml"] = new(5, Jobs, "run rollup"),
        ["Z05-tie-break.product.yaml"] = new(5, Jobs, "run rollup"),
        ["Z05-tie-break.workforce.yaml"] = new(5, Jobs, "run rollup"),
        ["Z06-visitor-days.workforce.yaml"] = new(4, Jobs, "a request starts the overdue day close of the day before"),
        ["Z06-visitor-days.yaml"] = new(4, Jobs, "run day-close"),
        ["Z07-day-close.product.yaml"] = new(2, Jobs, "run day-close"),
        ["Z07-day-close.workforce.yaml"] = new(3, Jobs, "run day-close"),
        ["Z08-rollup-repeat.yaml"] = new(4, Jobs, "run rollup"),
        ["Z10-collector.workforce.yaml"] = new(1, Http, "collect"),
        ["Z11-views-none.yaml"] = new(4, Http, "collect"),
        ["Z13-day-close-overdue.yaml"] = new(4, Http, "meta endpoint and the day close a request starts"),
        ["Z14-no-browser-time.yaml"] = new(1, Http, "collect"),
        ["Z15-no-person.product.yaml"] = new(6, Jobs, "run rollup"),
        ["Z15-no-person.yaml"] = new(6, Jobs, "run rollup"),
        ["Z16-custom-profile.yaml"] = new(4, Jobs, "run rollup"),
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
            Assert.Contains(p.Issue, new[] { Jobs, Queries, Http });
            Assert.True(p.Step >= 1);
        }
    }

    [Fact]
    public void NoPendingScenarioHidesAnEarlierUnportedStep()
    {
        // Every step before the pinned one is an action the runner supports.
        foreach (var (file, p) in Pending)
        {
            var steps = ((List<object?>)Load(file)["steps"]!).Cast<JObject>().ToList();
            Assert.True(p.Step <= steps.Count, file);
            for (var i = 0; i < p.Step - 1; i++)
            {
                Assert.False(steps[i].Has("run") || steps[i].Has("query") || steps[i].Has("collect"), $"{file} step {i + 1}");
                Assert.False(steps[i]["expect"] is JObject e && e.Has("meta"), $"{file} step {i + 1}");
            }
        }
    }

    [Fact]
    public void TheSupportedScenariosAreTheOnesThatNeedOnlyIngestionAndStorage()
    {
        var supported = Files.Where(f => !Pending.ContainsKey(f)).ToList();
        Assert.Equal(
            ["Z02-route-template.yaml", "Z09-props-allow-list.yaml", "Z11-views.yaml", "Z12-config-refused.public-site.yaml", "Z12-config-refused.workforce.yaml"],
            supported);
    }
}
