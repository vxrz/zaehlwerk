using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

public class ComplianceTests
{
    public static IEnumerable<object[]> Cases() => TestSupport.CaseNames();

    [Theory]
    [MemberData(nameof(Cases))]
    public void DescriptionMatchesTheSpecCaseByteForByte(string name)
    {
        var file = TestSupport.ReadCase(name);
        var expected = Js.Stringify(JsonTree.Parse(file.GetProperty("description").GetRawText()));
        var json = Compliance.DescribeConfiguration(TestSupport.Options(file.GetProperty("config"))).ToJson();

        // `software` differs between SDKs and versions; it sits just before the fingerprint.
        var software = $"\"software\":{{\"name\":\"zaehlwerk\",\"version\":\"{SdkInfo.Version}\"}},";
        Assert.Contains(software, json, StringComparison.Ordinal);
        Assert.Equal(expected, json.Replace(software, string.Empty, StringComparison.Ordinal));
    }

    [Fact]
    public void EverySpecCaseIsCovered()
    {
        Assert.True(Cases().Count() >= 8);
    }

    [Fact]
    public void TheDescriptionDoesNotDependOnTheOrderOfDictionaries()
    {
        var a = new ZaehlwerkOptions
        {
            Profile = "product",
            Props = new Dictionary<string, IReadOnlyList<string>> { ["b"] = ["y", "x"], ["a"] = ["z"] },
        };
        var b = new ZaehlwerkOptions
        {
            Profile = "product",
            Props = new Dictionary<string, IReadOnlyList<string>> { ["a"] = ["z"], ["b"] = ["x", "y"] },
        };
        Assert.Equal(
            Compliance.DescribeConfiguration(a).ToJson(),
            Compliance.DescribeConfiguration(b).ToJson());
    }

    [Fact]
    public void ExcludedRoutesAndOriginsAreSortedByUtf16()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions
        {
            Profile = "product",
            Routes = new RoutesOptions { Exclude = ["/b", "ä", "/a", "/b", "\U0001F600", "Ａ"] },
        });
        // U+1F600 is the surrogates D83D DE00, which sort before U+FF21.
        Assert.Equal(["/a", "/b", "ä", "\U0001F600", "Ａ"], d.PageViews.ExcludedRoutes);
    }

    [Fact]
    public void ReportsTheHostClockAndHostRules()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions
        {
            Profile = "product",
            Now = () => 0,
            ViewsRule = _ => true,
            Collector = new CollectorOptions { RoutesRule = _ => true },
        });
        Assert.Contains("\"clock\":\"host\"", d.ToJson(), StringComparison.Ordinal);
        Assert.Equal("host_rule", d.PageViews.Server);
        Assert.Equal(CollectorRoutesKind.HostRule, d.PageViews.Collector.Routes.Kind);
    }

    [Fact]
    public void AUserIdIsOnlyListedWhenTheHostIdentifies()
    {
        var without = Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "product" });
        var with = Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "product", Identify = _ => null });
        Assert.DoesNotContain(IdentitySource.UserId, without.Visitor.Identity);
        Assert.Contains(IdentitySource.UserId, with.Visitor.Identity);
    }

    [Fact]
    public void CountryNeedsTheProfileAndALookup()
    {
        Assert.False(Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "product" }).Fields.Country);
        Assert.True(Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "product", Country = _ => null }).Fields.Country);
    }

    [Fact]
    public void EventsWithoutPersonAreDeclaredAndListed()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions
        {
            Profile = "workforce",
            Events = ["a.b"],
            EventsWithoutPerson = ["x.y", "x.y"],
        });
        Assert.Equal(["a.b", "x.y"], d.Events.Declared);
        Assert.Equal(["x.y"], d.Events.WithoutPerson);
    }
}
