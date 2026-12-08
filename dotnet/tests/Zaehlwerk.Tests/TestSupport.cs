using System.Text.Json;

namespace Zaehlwerk.Tests;

internal static class TestSupport
{
    public static string RepoDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "AGENTS.md")))
        {
            dir = dir.Parent;
        }
        return dir?.FullName ?? throw new InvalidOperationException("repository root not found");
    }

    public static string CasesDir() => Path.Combine(RepoDir(), "spec", "compliance");

    public static IEnumerable<object[]> CaseNames() =>
        Directory.GetFiles(CasesDir(), "*.json")
            .Select(f => new object[] { Path.GetFileNameWithoutExtension(f) })
            .OrderBy(a => (string)a[0], StringComparer.Ordinal);

    public static JsonElement ReadCase(string name)
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(CasesDir(), name + ".json")));
        return doc.RootElement.Clone();
    }

    /// <summary>The settings a case file gives, as options. Host functions stand in as functions that must not be called.</summary>
    public static ZaehlwerkOptions Options(JsonElement config)
    {
        var o = new ZaehlwerkOptions();
        foreach (var p in config.EnumerateObject())
        {
            var v = p.Value;
            switch (p.Name)
            {
                case "profile":
                    if (v.ValueKind == JsonValueKind.String)
                    {
                        o.Profile = v.GetString();
                    }
                    else
                    {
                        o.CustomProfile = Custom(v);
                    }
                    break;
                case "app": o.App = v.GetString(); break;
                case "tablePrefix": o.TablePrefix = v.GetString(); break;
                case "basePath": o.BasePath = v.GetString(); break;
                case "maxPeriodDays": o.MaxPeriodDays = v.GetInt32(); break;
                case "k": o.K = v.GetInt32(); break;
                case "retention":
                    o.Retention = new RetentionOptions
                    {
                        RollupHourMonths = Int(v, "rollupHourMonths"),
                        RollupDayMonths = Int(v, "rollupDayMonths"),
                        RawDays = Int(v, "rawDays"),
                    };
                    break;
                case "props":
                    o.Props = (IReadOnlyDictionary<string, IReadOnlyList<string>>?)v.EnumerateObject().ToDictionary(x => x.Name, x => (IReadOnlyList<string>)Strings(x.Value), StringComparer.Ordinal);
                    break;
                case "events": o.Events = Strings(v); break;
                case "eventsWithoutPerson": o.EventsWithoutPerson = Strings(v); break;
                case "modules": o.Modules = new ModulesOptions { Depth = v.GetProperty("depth").GetInt32() }; break;
                case "routes":
                    o.Routes = new RoutesOptions { Exclude = v.TryGetProperty("exclude", out var ex) ? Strings(ex) : null };
                    break;
                case "views":
                    if (v.ValueKind == JsonValueKind.String)
                    {
                        o.Views = Enum.Parse<ViewsMode>(v.GetString()!, ignoreCase: true);
                    }
                    else
                    {
                        o.ViewsRule = _ => throw new InvalidOperationException("a host function was called");
                    }
                    break;
                case "bots": o.Bots = Enum.Parse<BotsMode>(v.GetString()!, ignoreCase: true); break;
                case "identify": o.Identify = _ => throw new InvalidOperationException("a host function was called"); break;
                case "country": o.Country = _ => throw new InvalidOperationException("a host function was called"); break;
                case "now": o.Now = () => throw new InvalidOperationException("a host function was called"); break;
                case "jobs":
                    if (v.ValueKind == JsonValueKind.String)
                    {
                        o.Jobs = Enum.Parse<JobsMode>(v.GetString()!, ignoreCase: true);
                    }
                    else
                    {
                        o.JobsDriver = new Driver();
                    }
                    break;
                case "accessLog": o.AccessLog = v.GetBoolean(); break;
                case "collector":
                    if (v.ValueKind == JsonValueKind.True)
                    {
                        o.Collector = new CollectorOptions();
                    }
                    else if (v.ValueKind == JsonValueKind.Object)
                    {
                        o.Collector = Collector(v);
                    }
                    break;
                case "trustProxy":
                    o.TrustProxy = v.ValueKind == JsonValueKind.Number
                        ? TrustProxyOptions.FromHops(v.GetInt32())
                        : TrustProxyOptions.FromAddresses(Strings(v));
                    break;
                case "dashboard":
                    o.Dashboard = new DashboardOptions
                    {
                        Title = v.TryGetProperty("title", out var t) ? t.GetString() : null,
                        Locale = v.TryGetProperty("locale", out var l) ? Enum.Parse<Locale>(l.GetString()!, ignoreCase: true) : null,
                        Theme = v.TryGetProperty("theme", out var th)
                            ? th.EnumerateObject().ToDictionary(x => x.Name, x => x.Value.GetString()!, StringComparer.Ordinal)
                            : null,
                    };
                    break;
                case "authorize":
                case "onAccess":
                case "onWarning":
                    // Not ported yet: they matter with the query layer.
                    break;
                default:
                    throw new InvalidOperationException($"the case file has a setting the test does not know: {p.Name}");
            }
        }
        return o;
    }

    private static CollectorOptions Collector(JsonElement v)
    {
        var c = new CollectorOptions { BodyLimit = Int(v, "bodyLimit"), RateLimit = Int(v, "rateLimit"), RateLimitPerAddress = Int(v, "rateLimitPerAddress") };
        if (v.TryGetProperty("routes", out var routes))
        {
            if (routes.ValueKind == JsonValueKind.Array)
            {
                c.Routes = Strings(routes);
            }
            else
            {
                c.RoutesRule = _ => throw new InvalidOperationException("a host function was called");
            }
        }
        if (v.TryGetProperty("origins", out var origins))
        {
            c.Origins = Strings(origins);
        }
        return c;
    }

    private static CustomProfile Custom(JsonElement v)
    {
        var c = new CustomProfile { Id = v.GetProperty("id").GetString()!, For = v.GetProperty("for").GetString()! };
        foreach (var p in v.EnumerateObject())
        {
            var x = p.Value;
            switch (p.Name)
            {
                case "id":
                case "for":
                    break;
                case "extends": c.Extends = x.GetString(); break;
                case "k": c.K = new CustomK { Default = Int(x, "default"), Min = Int(x, "min") }; break;
                case "query":
                    c.SuppressedRows = x.GetProperty("suppressed_rows").GetString() == "hide" ? SuppressedRows.Hide : SuppressedRows.Show;
                    break;
                default:
                    throw new InvalidOperationException($"the case file has a profile field the test does not know: {p.Name}");
            }
        }
        return c;
    }

    private static int? Int(JsonElement v, string name) => v.TryGetProperty(name, out var n) ? n.GetInt32() : null;

    private static string[] Strings(JsonElement v) => [.. v.EnumerateArray().Select(x => x.GetString()!)];

    private sealed class Driver : IJobsDriver
    {
        public string Name => "test";
    }
}
