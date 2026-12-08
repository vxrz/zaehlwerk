using Xunit;

namespace Zaehlwerk.Tests;

public class ConfigTests
{
    private static ZaehlwerkOptions Product(Action<ZaehlwerkOptions> change)
    {
        var o = new ZaehlwerkOptions { Profile = "product" };
        change(o);
        return o;
    }

    private static string Refused(ZaehlwerkOptions o, string setting)
    {
        var e = Assert.Throws<ZaehlwerkConfigException>(() => Compliance.DescribeConfiguration(o));
        Assert.Equal(setting, e.Setting);
        Assert.StartsWith($"zaehlwerk: invalid configuration: {setting}: ", e.Message, StringComparison.Ordinal);
        return e.Message;
    }

    private static ZaehlwerkOptions NoPerson() => new()
    {
        CustomProfile = new CustomProfile { Id = "nopers", For = "x", Extends = "product", EventsWithoutPersonAllowed = false },
        EventsWithoutPerson = ["a"],
    };

    public static TheoryData<string, ZaehlwerkOptions, string> Refusals() => new()
    {
        { "no profile", new ZaehlwerkOptions(), "profile" },
        { "unknown profile", new ZaehlwerkOptions { Profile = "nope" }, "profile" },
        { "profile and custom", new ZaehlwerkOptions { Profile = "product", CustomProfile = new CustomProfile { Id = "a", For = "x", Extends = "product" } }, "profile" },
        { "empty app", Product(o => o.App = string.Empty), "app" },
        { "long app", Product(o => o.App = new string('a', 65)), "app" },
        { "table prefix upper", Product(o => o.TablePrefix = "ZW_"), "tablePrefix" },
        { "table prefix newline", Product(o => o.TablePrefix = "zw_\n"), "tablePrefix" },
        { "table prefix long", Product(o => o.TablePrefix = new string('a', 17)), "tablePrefix" },
        { "k under min", new ZaehlwerkOptions { Profile = "workforce", K = 4 }, "k" },
        { "k zero", Product(o => o.K = 0), "k" },
        { "max period", Product(o => o.MaxPeriodDays = 0), "maxPeriodDays" },
        { "empty event name in props", Product(o => o.Props = new Dictionary<string, IReadOnlyList<string>> { [string.Empty] = ["a"] }), "props" },
        { "empty prop key", Product(o => o.Props = new Dictionary<string, IReadOnlyList<string>> { ["e"] = [string.Empty] }), "props.e" },
        { "empty event", Product(o => o.Events = ["a", string.Empty]), "events" },
        { "empty event without person", new ZaehlwerkOptions { Profile = "workforce", EventsWithoutPerson = [string.Empty] }, "eventsWithoutPerson" },
        { "events without person not allowed", NoPerson(), "eventsWithoutPerson" },
        { "event without person is a route", new ZaehlwerkOptions { Profile = "workforce", EventsWithoutPerson = ["/a"] }, "eventsWithoutPerson" },
        { "modules too deep", Product(o => o.Modules = new ModulesOptions { Depth = 9 }), "modules.depth" },
        { "modules zero", Product(o => o.Modules = new ModulesOptions { Depth = 0 }), "modules.depth" },
        { "routes exclude empty", Product(o => o.Routes = new RoutesOptions { Exclude = [string.Empty] }), "routes.exclude" },
        { "views and rule", Product(o => { o.Views = ViewsMode.All; o.ViewsRule = _ => true; }), "views" },
        { "bots separate", Product(o => o.Bots = BotsMode.Separate), "bots" },
        { "identify without user ids", new ZaehlwerkOptions { Profile = "public-site", Identify = _ => null }, "identify" },
        { "country not kept", new ZaehlwerkOptions { Profile = "workforce", Country = _ => null }, "country" },
        { "jobs and driver", Product(o => { o.Jobs = JobsMode.Auto; o.JobsDriver = new Driver(); }), "jobs" },
        { "access log required", new ZaehlwerkOptions { Profile = "workforce", AccessLog = false }, "accessLog" },
        { "dashboard title blank", Product(o => o.Dashboard = new DashboardOptions { Title = " ﻿" }), "dashboard.title" },
        { "dashboard title long", Product(o => o.Dashboard = new DashboardOptions { Title = new string('a', 201) }), "dashboard.title" },
        { "theme key", Product(o => o.Dashboard = new DashboardOptions { Theme = new Dictionary<string, string> { ["color"] = "red" } }), "dashboard.theme.color" },
        { "theme key trailing newline", Product(o => o.Dashboard = new DashboardOptions { Theme = new Dictionary<string, string> { ["--zw-a\n"] = "red" } }), "dashboard.theme.--zw-a\n" },
        { "theme value brace", Product(o => o.Dashboard = new DashboardOptions { Theme = new Dictionary<string, string> { ["--zw-a"] = "red}" } }), "dashboard.theme.--zw-a" },
        { "theme value comment", Product(o => o.Dashboard = new DashboardOptions { Theme = new Dictionary<string, string> { ["--zw-a"] = "red/*x" } }), "dashboard.theme.--zw-a" },
        { "theme value empty", Product(o => o.Dashboard = new DashboardOptions { Theme = new Dictionary<string, string> { ["--zw-a"] = string.Empty } }), "dashboard.theme.--zw-a" },
        { "base path", Product(o => o.BasePath = "zw"), "basePath" },
        { "base path double slash", Product(o => o.BasePath = "/a//b"), "basePath" },
        { "retention above profile", Product(o => o.Retention = new RetentionOptions { RollupDayMonths = 999 }), "retention.rollupDayMonths" },
        { "retention hour above", Product(o => o.Retention = new RetentionOptions { RollupHourMonths = 999 }), "retention.rollupHourMonths" },
        { "retention negative", Product(o => o.Retention = new RetentionOptions { RawDays = -1 }), "retention.rawDays" },
        { "raw days under day close", new ZaehlwerkOptions { Profile = "workforce", Retention = new RetentionOptions { RawDays = 1 } }, "retention.rawDays" },
        { "trust proxy hops", Product(o => o.TrustProxy = TrustProxyOptions.FromHops(17)), "trustProxy" },
        { "trust proxy list", Product(o => o.TrustProxy = TrustProxyOptions.FromAddresses([string.Empty])), "trustProxy" },
        { "collector routes both", Product(o => o.Collector = new CollectorOptions { Routes = [], RoutesRule = _ => true }), "collector.routes" },
        { "collector routes empty entry", Product(o => o.Collector = new CollectorOptions { Routes = [string.Empty] }), "collector.routes" },
        { "collector routes required", new ZaehlwerkOptions { Profile = "workforce", Collector = new CollectorOptions() }, "collector" },
        { "collector origins", Product(o => o.Collector = new CollectorOptions { Origins = [string.Empty] }), "collector.origins" },
        { "collector body limit", Product(o => o.Collector = new CollectorOptions { BodyLimit = 0 }), "collector.bodyLimit" },
        { "collector rate limit", Product(o => o.Collector = new CollectorOptions { RateLimit = 0 }), "collector.rateLimit" },
        { "collector per address", Product(o => o.Collector = new CollectorOptions { RateLimitPerAddress = -1 }), "collector.rateLimitPerAddress" },
        { "collector body too big", Product(o => o.Collector = new CollectorOptions { BodyLimit = 65_537 }), "collector.bodyLimit" },
        { "custom profile problem", new ZaehlwerkOptions { CustomProfile = new CustomProfile { Id = "Bad", For = "x" } }, "profile.id" },
        { "custom profile consistency", new ZaehlwerkOptions { CustomProfile = new CustomProfile { Id = "ok", For = "x", Extends = "product", K = new CustomK { Default = 1, Min = 0 } } }, "profile.k.min" },
    };

    [Theory]
    [MemberData(nameof(Refusals))]
    public void RefusesAndNamesTheSetting(string name, ZaehlwerkOptions options, string setting)
    {
        _ = name;
        Refused(options, setting);
    }

    [Fact]
    public void MessagesSaySpecifically()
    {
        Assert.EndsWith(
            "must be one of public-site, product, workforce (or an earlier name: internal-betrvg), or a custom profile",
            Refused(new ZaehlwerkOptions(), "profile"),
            StringComparison.Ordinal);
        Assert.EndsWith(
            "must be an integer of at least 5 under workforce",
            Refused(new ZaehlwerkOptions { Profile = "workforce", K = 4 }, "k"),
            StringComparison.Ordinal);
        Assert.EndsWith(
            "workforce does not allow events without a person",
            Refused(NoPerson(), "eventsWithoutPerson").Replace("nopers", "workforce", StringComparison.Ordinal),
            StringComparison.Ordinal);
        Assert.EndsWith(
            "is 999 but the profile allows at most 25; it can only be shortened",
            Refused(Product(o => o.Retention = new RetentionOptions { RollupDayMonths = 999 }), "retention.rollupDayMonths"),
            StringComparison.Ordinal);
    }

    [Fact]
    public void ReportsTheFirstProblemInTheOrderOfTheTypeScriptChecks()
    {
        // profile before app before k before props.
        var o = new ZaehlwerkOptions { Profile = "workforce", App = string.Empty, K = 1 };
        Refused(o, "app");
        o.App = "a";
        Refused(o, "k");
        o.K = 5;
        o.Props = new Dictionary<string, IReadOnlyList<string>> { ["z"] = [string.Empty], ["a"] = [string.Empty] };
        Refused(o, "props.a");
    }

    [Fact]
    public void AnEmptyConfigurationWithAProfileIsAccepted()
    {
        Assert.NotNull(Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "public-site" }));
        Assert.NotNull(Compliance.DescribeConfiguration(new ZaehlwerkOptions { Profile = "internal-betrvg" }));
    }

    [Fact]
    public void ErrorsShareOneBase()
    {
        Assert.IsAssignableFrom<ZaehlwerkException>(new ZaehlwerkConfigException("a", "b"));
        Assert.IsAssignableFrom<ZaehlwerkException>(new ProfileException("a", "b"));
    }

    private sealed class Driver : IJobsDriver
    {
        public string Name => "test";
    }
}
