using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests.Scenarios;

/// <summary>
/// Runs every file of spec/scenarios on every backend, for each of its
/// profiles. Beacons and the meta endpoint go through the HTTP handler.
/// </summary>
public class ScenarioTests
{
    private static string ScenarioDir => Path.Combine(TestSupport.RepoDir(), "spec", "scenarios");

    public static IEnumerable<string> Files =>
        Directory.GetFiles(ScenarioDir, "Z*.yaml").Select(Path.GetFileName).OfType<string>().Order(StringComparer.Ordinal);

    public static IEnumerable<object[]> Cases =>
        Files.SelectMany(f => TestDb.Backends.Select(b => new object[] { f, b }));

    private static JObject Load(string file) => YamlTree.Load(File.ReadAllText(Path.Combine(ScenarioDir, file)));

    [Theory]
    [MemberData(nameof(Cases))]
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

    [Fact]
    public void EveryScenarioFileIsRun()
    {
        // Z01 to Z29, none of them skipped.
        Assert.Equal(29, Files.Count());
    }
}
