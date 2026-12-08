using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

public class ProfileTests
{
    private static string Shipped() => System.Text.Encoding.UTF8.GetString(Assets.Read("profiles.json"));

    /// <summary>The shipped document with a change applied to it.</summary>
    private static string Document(Action<JsonObject> change)
    {
        var doc = JsonNode.Parse(Shipped())!.AsObject();
        change(doc);
        return doc.ToJsonString();
    }

    private static ProfileException Fails(string json, string path)
    {
        var e = Assert.Throws<ProfileException>(() => ProfileCatalog.Parse(json));
        Assert.Equal(path, e.Path);
        return e;
    }

    [Fact]
    public void LoadsTheShippedFile()
    {
        var catalog = ProfileCatalog.Load();
        Assert.Equal(["public-site", "product", "workforce"], catalog.Ids);
        Assert.Equal("workforce", catalog.Aliases["internal-betrvg"]);
        Assert.Same(catalog.Get("workforce"), catalog.Get("internal-betrvg"));
        foreach (var id in catalog.Ids)
        {
            var p = catalog.Get(id);
            Assert.True(p.K.Min >= 1 && !p.PerPersonViews && p.RollupDay.Enabled, id);
        }
        Assert.Throws<KeyNotFoundException>(() => catalog.Get("nope"));
    }

    [Fact]
    public void AliasesAreOptionalInTheDocument()
    {
        var without = ProfileCatalog.Parse(Document(d => d.Remove("aliases")));
        Assert.Empty(without.Aliases);
        Assert.False(without.TryResolve("internal-betrvg", out _));
        Assert.True(without.TryResolve("workforce", out var id) && id == "workforce");

        var with = ProfileCatalog.Parse(Document(d => d["aliases"] = new JsonObject { ["staff"] = "workforce" }));
        Assert.True(with.TryResolve("staff", out id) && id == "workforce");
    }

    [Theory]
    [InlineData("unknown target")]
    [InlineData("built-in name")]
    [InlineData("bad name")]
    [InlineData("not a string")]
    public void BadAliasesAreRefused(string kind)
    {
        var alias = kind switch
        {
            "unknown target" => new JsonObject { ["staff"] = "nope" },
            "built-in name" => new JsonObject { ["product"] = "workforce" },
            "bad name" => new JsonObject { ["Staff Room"] = "workforce" },
            _ => new JsonObject { ["staff"] = 1 },
        };
        var name = alias.First().Key;
        Fails(Document(d => d["aliases"] = alias), $"aliases.{name}");
    }

    [Fact]
    public void ADocumentThatIsNotJsonIsRefused()
    {
        Fails("{", "document");
        Fails("[]", "document");
        Fails("{\"profiles\":{}}", "profiles");
        Fails("{\"profiles\":1}", "profiles");
    }

    private static string Change(Action<JsonObject> change) =>
        Document(d => change(d["profiles"]!["product"]!.AsObject()));

    [Theory]
    [MemberData(nameof(DocumentFaults))]
    public void ADocumentFaultNamesTheField(string name, Action<JsonObject> change, string path)
    {
        _ = name;
        Fails(Change(change), $"profiles.product.{path}");
    }

    public static TheoryData<string, Action<JsonObject>, string> DocumentFaults() => new()
    {
        { "unknown field", p => p["typo"] = 1, "typo" },
        { "unknown nested field", p => p["k"]!["typo"] = 1, "k.typo" },
        { "unknown rollup field", p => p["rollups"]!["hour"]!["typo"] = 1, "rollups.hour.typo" },
        { "not a mapping", p => p["k"] = 1, "k" },
        { "identity not a list", p => p["visitor"]!["identity"] = "ip_ua", "visitor.identity" },
        { "wrong identity", p => p["visitor"]!["identity"] = new JsonArray("cookie"), "visitor.identity[0]" },
        { "wrong type", p => p["referrer_host"] = "yes", "referrer_host" },
        { "device storage", p => p["device_storage"] = "cookie", "device_storage" },
        { "negative", p => p["k"]!["min"] = -1, "k.min" },
        { "fraction", p => p["raw_retention"] = 1.5, "raw_retention" },
        { "per person views", p => p["per_person_views"] = true, "per_person_views" },
        { "repeated identity", p => p["visitor"]!["identity"] = new JsonArray("ip_ua", "ip_ua"), "visitor.identity" },
        { "empty identity", p => p["visitor"]!["identity"] = new JsonArray(), "visitor.identity" },
        { "k min zero", p => p["k"] = new JsonObject { ["default"] = 0, ["min"] = 0 }, "k.min" },
        { "k default under min", p => p["k"] = new JsonObject { ["default"] = 1, ["min"] = 2 }, "k.default" },
        { "raw retention zero", p => p["raw_retention"] = 0, "raw_retention" },
        { "day rollup off", p => p["rollups"]!["day"]!["enabled"] = false, "rollups.day.enabled" },
        { "hour retention zero", p => p["rollups"]!["hour"]!["retention_months"] = 0, "rollups.hour.retention_months" },
        { "day retention zero", p => p["rollups"]!["day"]!["retention_months"] = 0, "rollups.day.retention_months" },
        { "hourly at day resolution", p => p["time_resolution"] = "day", "rollups.hour.enabled" },
        { "hourly with day close", p => p["raw_retention"] = "day_close", "rollups.hour.enabled" },
        { "default country not allowed", p => p["country"] = new JsonObject { ["allowed"] = false, ["default"] = true }, "country.default" },
        { "required log not enabled", p => p["access_log"] = new JsonObject { ["enabled"] = false, ["required"] = true, ["exportable"] = false }, "access_log.enabled" },
        { "exportable log not enabled", p => p["access_log"] = new JsonObject { ["enabled"] = false, ["required"] = false, ["exportable"] = true }, "access_log.enabled" },
        { "suppressed rows", p => p["query"]!["suppressed_rows"] = "maybe", "query.suppressed_rows" },
    };

    [Fact]
    public void TheFirstFaultComesFirstWhateverTheKeyOrder()
    {
        var json = Change(p =>
        {
            p["zzz"] = 1;
            p["aaa"] = 1;
        });
        Fails(json, "profiles.product.aaa");
    }

    private static CustomProfile Mine(Action<CustomProfile>? change = null)
    {
        var c = new CustomProfile { Id = "small-team", For = "A team of eight", Extends = "workforce" };
        change?.Invoke(c);
        return c;
    }

    private static ProfileException Refused(CustomProfile c, string path)
    {
        var e = Assert.Throws<ZaehlwerkConfigException>(() => Compliance.DescribeConfiguration(new ZaehlwerkOptions { CustomProfile = c }));
        Assert.Equal(path, e.Setting);
        return new ProfileException(e.Setting, e.Message);
    }

    [Fact]
    public void ACustomProfileIsMergedOverItsBase()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions
        {
            CustomProfile = Mine(c => c.K = new CustomK { Default = 5, Min = 4 }),
        });
        Assert.Equal(5, d.Answers.K);
        Assert.Equal(4, d.Answers.KMin);
        Assert.True(d.Profile.Custom);
        Assert.Equal("workforce", d.Profile.Extends);
        Assert.Equal(ProfileCatalog.Load().Get("workforce").Visitor.HashKept, d.Visitor.HashKept);
    }

    [Fact]
    public void ACustomProfileMayExtendAnAliasButNotTakeItsName()
    {
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions { CustomProfile = Mine(c => c.Extends = "internal-betrvg") });
        Assert.Equal("internal-betrvg", d.Profile.Extends);
        Refused(Mine(c => c.Id = "internal-betrvg"), "profile.id");
        Refused(Mine(c => c.Id = "product"), "profile.id");
    }

    [Fact]
    public void ACustomProfileWithoutABaseNeedsEveryField()
    {
        Refused(new CustomProfile { Id = "a", For = "x" }, "profile.visitor");
    }

    [Fact]
    public void ACustomProfileWithoutABaseCanBeComplete()
    {
        var c = new CustomProfile
        {
            Id = "whole",
            For = "Everything given",
            Visitor = new CustomVisitor { Identity = [IdentitySource.IpUa], HashKept = HashKept.UntilDayClose },
            ReferrerHost = false,
            UtmSource = false,
            Country = new CustomCountry { Allowed = false, Default = false },
            TimeResolution = TimeResolution.Day,
            RawRetention = RawRetention.DayClose,
            RollupHour = new CustomRollup { Enabled = false, RetentionMonths = 1 },
            RollupDay = new CustomRollup { Enabled = true, RetentionMonths = 12 },
            K = new CustomK { Default = 5, Min = 5 },
            AccessLog = new CustomAccessLog { Enabled = true, Required = false, Exportable = false },
            EventsWithoutPersonAllowed = false,
            CollectorRoutesRequired = true,
            SuppressedRows = SuppressedRows.Hide,
        };
        var d = Compliance.DescribeConfiguration(new ZaehlwerkOptions { CustomProfile = c });
        Assert.Null(d.Profile.Extends);
        Assert.Equal(12, d.Retention.RollupDayMonths);
    }

    public static TheoryData<string, Action<CustomProfile>, string> CustomFaults() => new()
    {
        { "bad id", c => c.Id = "Bad Id", "profile.id" },
        { "id with newline", c => c.Id = "ok\n", "profile.id" },
        { "long id", c => c.Id = "a" + new string('b', 32), "profile.id" },
        { "blank for", c => c.For = " ", "profile.for" },
        { "newline in for", c => c.For = "a\nb", "profile.for" },
        { "long for", c => c.For = new string('a', 121), "profile.for" },
        { "unknown extends", c => c.Extends = "nope", "profile.extends" },
        { "device storage", c => c.DeviceStorage = "cookie", "profile.device_storage" },
        { "per person views", c => c.PerPersonViews = true, "profile.per_person_views" },
        { "negative k", c => c.K = new CustomK { Min = -1 }, "profile.k.min" },
        { "negative raw retention", c => c.RawRetention = RawRetention.ForDays(-1), "profile.raw_retention" },
        { "negative rollup retention", c => c.RollupDay = new CustomRollup { RetentionMonths = -1 }, "profile.rollups.day.retention_months" },
        { "no identity", c => c.Visitor = new CustomVisitor { Identity = [] }, "profile.visitor.identity" },
        { "repeated identity", c => c.Visitor = new CustomVisitor { Identity = [IdentitySource.IpUa, IdentitySource.IpUa] }, "profile.visitor.identity" },
        { "k min 0", c => c.K = new CustomK { Default = 0, Min = 0 }, "profile.k.min" },
        { "k default under min", c => c.K = new CustomK { Default = 3, Min = 4 }, "profile.k.default" },
        { "raw retention under a day", c => { c.Extends = "product"; c.RawRetention = RawRetention.ForDays(0); }, "profile.raw_retention" },
        { "day rollup off", c => c.RollupDay = new CustomRollup { Enabled = false }, "profile.rollups.day.enabled" },
        { "hour retention under a month", c => { c.Extends = "product"; c.RollupHour = new CustomRollup { RetentionMonths = 0 }; }, "profile.rollups.hour.retention_months" },
        { "day retention under a month", c => c.RollupDay = new CustomRollup { RetentionMonths = 0 }, "profile.rollups.day.retention_months" },
        { "hourly rollup at day resolution", c => c.RollupHour = new CustomRollup { Enabled = true, RetentionMonths = 1 }, "profile.rollups.hour.enabled" },
        { "hourly rollup with day close", c => { c.Extends = "product"; c.RawRetention = RawRetention.DayClose; }, "profile.rollups.hour.enabled" },
        { "default country without allowed", c => c.Country = new CustomCountry { Allowed = false, Default = true }, "profile.country.default" },
        { "required log not enabled", c => c.AccessLog = new CustomAccessLog { Enabled = false, Required = true }, "profile.access_log.enabled" },
        { "exportable log not enabled", c => c.AccessLog = new CustomAccessLog { Enabled = false, Required = false, Exportable = true }, "profile.access_log.enabled" },
    };

    [Theory]
    [MemberData(nameof(CustomFaults))]
    public void ACustomProfileFaultNamesTheField(string name, Action<CustomProfile> change, string path)
    {
        _ = name;
        Refused(Mine(change), path);
    }
}
