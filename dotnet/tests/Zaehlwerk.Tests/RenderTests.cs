using System.Text.RegularExpressions;
using Xunit;

namespace Zaehlwerk.Tests;

public partial class RenderTests
{
    private static string Snapshot(string name) =>
        File.ReadAllText(Path.Combine(
            TestSupport.RepoDir(), "ts", "packages", "zaehlwerk", "src", "compliance", "__snapshots__", name));

    private static ComplianceDescription Pinned(ZaehlwerkOptions options) =>
        Compliance.DescribeConfiguration(options) with { SoftwareVersion = "0.0.0-test" };

    private static ZaehlwerkOptions Steward() =>
        TestSupport.Options(TestSupport.ReadCase("steward.internal-betrvg").GetProperty("config"));

    public static TheoryData<string, Locale> Locales => new()
    {
        { "en", Locale.En },
        { "de", Locale.De },
    };

    [Theory]
    [MemberData(nameof(Locales))]
    public void StewardsConfiguration(string code, Locale locale) =>
        Assert.Equal(Snapshot($"steward.internal-betrvg.{code}.md"), Compliance.RenderCompliance(Pinned(Steward()), locale));

    [Theory]
    [MemberData(nameof(Locales))]
    public void EventsWithoutPerson(string code, Locale locale)
    {
        var options = Steward();
        options.EventsWithoutPerson = ["monitor.check_ran"];
        Assert.Equal(Snapshot($"without-person.internal-betrvg.{code}.md"), Compliance.RenderCompliance(Pinned(options), locale));
    }

    [Theory]
    [MemberData(nameof(Locales))]
    public void ACustomProfile(string code, Locale locale)
    {
        var options = TestSupport.Options(TestSupport.ReadCase("custom.small-team").GetProperty("config"));
        options.App = null;
        options.Events = null;
        Assert.Equal(Snapshot($"custom.small-team.{code}.md"), Compliance.RenderCompliance(Pinned(options), locale));
    }

    [Fact]
    public void PublicSiteWithTheCollector()
    {
        var options = new ZaehlwerkOptions { Profile = "public-site", Collector = new CollectorOptions() };
        Assert.Equal(Snapshot("defaults.public-site.en.md"), Compliance.RenderCompliance(Pinned(options), Locale.En));
    }

    [Fact]
    public void ProductWithTheOverridesItAllows()
    {
        var options = new ZaehlwerkOptions
        {
            Profile = "product",
            App = "shop",
            K = 10,
            Retention = new RetentionOptions { RawDays = 1, RollupHourMonths = 1, RollupDayMonths = 12 },
            Identify = _ => null,
            Country = _ => null,
            Jobs = JobsMode.Manual,
            Collector = new CollectorOptions { Routes = [] },
        };
        var md = Compliance.RenderCompliance(Pinned(options), Locale.De);
        Assert.Equal(Snapshot("overrides.product.de.md"), md);
        Assert.Contains("k = 10", md, StringComparison.Ordinal);
        Assert.Contains("für keine Route", md, StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(Locales))]
    public static void EveryProfileHasTheSameHeadings(string code, Locale locale)
    {
        _ = code;
        var all = Profiles
            .Select(p => Headings(Compliance.RenderCompliance(
                Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = p, AccessLog = true }), locale)))
            .ToList();
        Assert.Equal(8, all[0].Count);
        foreach (var h in all)
        {
            Assert.Equal(all[0], h);
        }
    }

    [Fact]
    public static void AnAliasKeepsItsNameAndItsGermanDescription()
    {
        var md = Compliance.RenderCompliance(
            Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "internal-betrvg" }), Locale.De);
        Assert.Contains("Profil `internal-betrvg` (von Beschäftigten genutzte Werkzeuge).", md, StringComparison.Ordinal);
    }

    [Fact]
    public static void TheHostClockIsSaid()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "product", Now = () => 0 });
        Assert.Contains("Times come from a clock the application provides", Compliance.RenderCompliance(d, Locale.En), StringComparison.Ordinal);
        Assert.Contains("Zeitangaben stammen aus einer Uhr, die die Anwendung vorgibt", Compliance.RenderCompliance(d, Locale.De), StringComparison.Ordinal);
        var plain = Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "product" });
        Assert.DoesNotContain("clock the application provides", Compliance.RenderCompliance(plain, Locale.En), StringComparison.Ordinal);
    }

    [Fact]
    public static void ModesAreWorded()
    {
        string Render(ZaehlwerkOptions o) =>
            Compliance.RenderCompliance(Compliance.DescribeConfiguration(o), Locale.En);
        Assert.Contains("for any route template", Render(new() { Profile = "product", Collector = new() }), StringComparison.Ordinal);
        Assert.Contains("for routes the application accepts", Render(new() { Profile = "product", Collector = new() { RoutesRule = _ => true } }), StringComparison.Ordinal);
        Assert.Contains("Page views from the browser: off.", Render(new() { Profile = "product" }), StringComparison.Ordinal);
        Assert.Contains("Server page views: none.", Render(new() { Profile = "product", Views = ViewsMode.None }), StringComparison.Ordinal);
        Assert.Contains("every request that matches a route", Render(new() { Profile = "product", Views = ViewsMode.All }), StringComparison.Ordinal);
        Assert.Contains("Deletion runs automatically in the application.", Render(new() { Profile = "product", Jobs = JobsMode.Auto }), StringComparison.Ordinal);
        Assert.Contains("job system", Render(new() { Profile = "product", JobsDriver = new TestDriver() }), StringComparison.Ordinal);
        Assert.Contains("salt and single events are still stored", Render(new() { Profile = "workforce", Jobs = JobsMode.Manual }), StringComparison.Ordinal);
        Assert.Contains("must do so at least once a day", Render(new() { Profile = "workforce", Jobs = JobsMode.Manual }), StringComparison.Ordinal);
    }

    [Fact]
    public static void LeavesThePurposeToTheOperatorAndNoLegalAssessment()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "workforce" });
        var en = Compliance.RenderCompliance(d, Locale.En);
        var de = Compliance.RenderCompliance(d, Locale.De);
        Assert.Contains("_Purpose: to be filled in by the operator._", en, StringComparison.Ordinal);
        Assert.Contains("_Zweck: vom Betreiber zu ergänzen._", de, StringComparison.Ordinal);
        Assert.Contains("Es wird kein", Compliance.RenderCompliance(
            Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "public-site" }), Locale.De), StringComparison.Ordinal);
    }

    [Fact]
    public static void GermanAddressesNoOneInformally()
    {
        var md = Compliance.RenderCompliance(Compliance.DescribeConfiguration(Steward()), Locale.De);
        Assert.DoesNotMatch(Informal(), md);
    }

    [GeneratedRegex(@"\b(du|dich|dir|dein\w*)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Informal();

    private static readonly string[] Profiles = ["public-site", "product", "workforce"];

    private static List<string> Headings(string md) =>
        [.. md.Split('\n').Where(l => l.StartsWith('#')).Select(l => l.TrimStart('#').TrimStart(' '))];

    private sealed class TestDriver : IJobsDriver
    {
        public string Name => "test";
    }
}
