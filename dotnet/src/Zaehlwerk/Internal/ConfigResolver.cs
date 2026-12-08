using System.Globalization;

namespace Zaehlwerk.Internal;

/// <summary>The configuration with every default applied, as far as it is ported.</summary>
internal sealed record ResolvedConfig(
    string ProfileId,
    bool Custom,
    string? Extends,
    Profile Profile,
    string App,
    int K,
    int MaxPeriodDays,
    RetentionOptions Retention,
    SortedDictionary<string, List<string>> Props,
    List<string> Events,
    List<string> EventsWithoutPerson,
    List<string> Exclude,
    string Views,
    bool Identify,
    bool Country,
    CollectorOptions? Collector,
    string Jobs,
    bool AccessLog,
    bool HostClock,
    int ModuleDepth,
    string BasePath,
    DashboardOptions? Dashboard);

/// <summary>Validates a <see cref="ZaehlwerkOptions"/> in the order the TypeScript SDK checks its settings.</summary>
internal static class ConfigResolver
{
    /// <summary>The largest body limit a collector may set, in bytes.</summary>
    public const int CollectMaxBodyLimit = 65_536;

    private static ZaehlwerkConfigException Bad(string setting, string detail) => new(setting, detail);

    private static string Inv(int n) => n.ToString(CultureInfo.InvariantCulture);

    private static bool Range(char c, char from, char to) => c >= from && c <= to;

    private static bool IsTablePrefix(string v) =>
        v.Length is >= 1 and <= 16 && v.All(c => Range(c, 'a', 'z') || Range(c, '0', '9') || c == '_');

    private static bool IsBasePath(string v) =>
        v.Length > 0 && v[0] == '/' && !v.Contains("//", StringComparison.Ordinal) &&
        v.All(c => Range(c, 'a', 'z') || Range(c, 'A', 'Z') || Range(c, '0', '9') || "._~-/".Contains(c, StringComparison.Ordinal));

    private static bool IsThemeKey(string v) =>
        v.StartsWith("--zw-", StringComparison.Ordinal) && v.Length > 5 &&
        v[5..].All(c => Range(c, 'a', 'z') || Range(c, '0', '9') || c == '-');

    /// <summary>
    /// A CSS value that cannot leave a declaration: 1 to 200 characters
    /// without <c>; { } &lt; &gt; \ " '</c> or control characters, and no <c>/*</c>.
    /// The comment check reads up to the first U+2028 or U+2029, as the
    /// TypeScript SDK's <c>.*</c> does.
    /// </summary>
    private static bool IsThemeValue(string v)
    {
        if (v.Length is < 1 or > 200 || v.Any(c => c < 0x20 || ";{}<>\\\"'".Contains(c, StringComparison.Ordinal)))
        {
            return false;
        }
        var end = v.IndexOfAny([(char)0x2028, (char)0x2029]);
        var firstLine = end < 0 ? v : v[..end];
        return !firstLine.Contains("/*", StringComparison.Ordinal);
    }

    private static void NonEmptyList(IReadOnlyList<string>? v, string setting, string detail = "must be a list of non-empty strings")
    {
        if (v is null || v.Any(string.IsNullOrEmpty))
        {
            throw Bad(setting, detail);
        }
    }

    private static int? Months(int? v, int max, string setting)
    {
        if (v is null)
        {
            return null;
        }
        if (v < 0)
        {
            throw Bad(setting, "must be a non-negative integer");
        }
        if (v > max)
        {
            throw Bad(setting, $"is {Inv(v.Value)} but the profile allows at most {Inv(max)}; it can only be shortened");
        }
        return v;
    }

    private static (string Id, bool Custom, string? Extends, Profile Profile) ResolveProfile(ZaehlwerkOptions input)
    {
        var builtIn = ProfileCatalog.Load();
        if (input.CustomProfile is not null)
        {
            if (input.Profile is not null)
            {
                throw Bad("profile", "give either a profile id or a custom profile, not both");
            }
            try
            {
                var c = input.CustomProfile.Resolve(builtIn);
                return (c.Id, true, c.Extends, c.Profile);
            }
            catch (ProfileException e)
            {
                throw Bad(e.Path, $"must be {e.Expected}");
            }
        }
        if (input.Profile is null || !builtIn.TryResolve(input.Profile, out _))
        {
            var earlier = builtIn.Aliases.Count == 0
                ? string.Empty
                : $" (or an earlier name: {string.Join(", ", builtIn.Aliases.Keys)})";
            throw Bad("profile", $"must be one of {string.Join(", ", builtIn.Ids)}{earlier}, or a custom profile");
        }
        // An alias keeps its name here, so the compliance description shows
        // what the host wrote (decision 0011).
        return (input.Profile, false, null, builtIn.Get(input.Profile));
    }

    /// <summary>Validates the options and applies the defaults. Throws <see cref="ZaehlwerkConfigException"/> naming the first bad setting.</summary>
    public static ResolvedConfig Resolve(ZaehlwerkOptions input)
    {
        ArgumentNullException.ThrowIfNull(input);
        var (id, custom, extends, profile) = ResolveProfile(input);

        var app = input.App ?? "default";
        if (app.Length is < 1 or > 64)
        {
            throw Bad("app", "must be a string of 1 to 64 characters");
        }

        if (input.TablePrefix is { } prefix && !IsTablePrefix(prefix))
        {
            throw Bad("tablePrefix", "must match [a-z0-9_]{1,16}");
        }

        var k = input.K ?? profile.K.Default;
        if (k < profile.K.Min)
        {
            throw Bad("k", $"must be an integer of at least {Inv(profile.K.Min)} under {id}");
        }

        var maxPeriodDays = input.MaxPeriodDays ?? 366;
        if (maxPeriodDays < 1)
        {
            throw Bad("maxPeriodDays", "must be a positive integer");
        }

        var props = new SortedDictionary<string, List<string>>(StringComparer.Ordinal);
        if (input.Props is not null)
        {
            foreach (var name in input.Props.Keys.Order(StringComparer.Ordinal))
            {
                if (name.Length == 0)
                {
                    throw Bad("props", "an event name is empty");
                }
                NonEmptyList(input.Props[name], $"props.{name}");
                props[name] = [.. input.Props[name]];
            }
        }
        var known = input.Events ?? [];
        if (input.Events is not null)
        {
            NonEmptyList(input.Events, "events");
        }
        var withoutPerson = input.EventsWithoutPerson ?? [];
        if (input.EventsWithoutPerson is not null)
        {
            NonEmptyList(input.EventsWithoutPerson, "eventsWithoutPerson");
        }
        if (withoutPerson.Count > 0 && !profile.EventsWithoutPersonAllowed)
        {
            throw Bad("eventsWithoutPerson", $"{id} does not allow events without a person");
        }
        if (withoutPerson.Any(n => n.StartsWith('/')))
        {
            throw Bad("eventsWithoutPerson", "a name starting with / is a route, and a view always has a person");
        }
        var events = Js.SortedUnique([.. known, .. withoutPerson]);

        if (input.Modules is { Depth: < 1 or > 8 })
        {
            throw Bad("modules.depth", "must be an integer from 1 to 8");
        }

        var exclude = new List<string>();
        if (input.Routes?.Exclude is { } ex)
        {
            NonEmptyList(ex, "routes.exclude", "must be a list of templates or prefixes ending in *");
            exclude = [.. ex];
        }

        string views;
        if (input.ViewsRule is not null)
        {
            if (input.Views is not null)
            {
                throw Bad("views", "give either a mode or a rule, not both");
            }
            views = "host_rule";
        }
        else
        {
            views = (input.Views ?? ViewsMode.Html) switch
            {
                ViewsMode.All => "all",
                ViewsMode.None => "none",
                _ => "html",
            };
        }
        if (input.Bots == BotsMode.Separate)
        {
            throw Bad("bots", "'separate' is not available yet");
        }

        if (input.Identify is not null && !profile.Visitor.Identity.Contains(IdentitySource.UserId))
        {
            throw Bad("identify", $"{id} uses no user ids");
        }
        if (input.Country is not null && !profile.Country.Allowed)
        {
            throw Bad("country", $"{id} keeps no country");
        }

        string jobs;
        if (input.JobsDriver is not null)
        {
            if (input.Jobs is not null)
            {
                throw Bad("jobs", "give either 'auto', 'manual' or a jobs driver, not several");
            }
            jobs = "host_driver";
        }
        else
        {
            jobs = input.Jobs == JobsMode.Manual ? "manual" : "auto";
        }

        var accessLog = input.AccessLog ?? profile.AccessLog.Enabled;
        if (!accessLog && profile.AccessLog.Required)
        {
            throw Bad("accessLog", $"{id} requires the access log");
        }

        CheckDashboard(input.Dashboard);

        if (input.BasePath is { } basePath && !IsBasePath(basePath))
        {
            throw Bad("basePath", "must be a path such as /zw (letters, digits, . _ ~ - and /)");
        }
        var retention = CheckRetention(input.Retention, profile);
        CheckTrustProxy(input.TrustProxy);
        CheckCollector(input.Collector, profile);

        return new ResolvedConfig(
            id,
            custom,
            extends,
            profile,
            app,
            k,
            maxPeriodDays,
            retention,
            props,
            events,
            Js.SortedUnique(withoutPerson),
            exclude,
            views,
            input.Identify is not null,
            input.Country is not null,
            input.Collector,
            jobs,
            accessLog,
            input.Now is not null,
            input.Modules?.Depth ?? 1,
            input.BasePath is { } path ? TrimBasePath(path) : "/zw",
            input.Dashboard);
    }

    /// <summary>The base path without trailing slashes; <c>/</c> for the root.</summary>
    private static string TrimBasePath(string path)
    {
        var trimmed = path.TrimEnd('/');
        return trimmed.Length == 0 ? "/" : trimmed;
    }

    private static void CheckDashboard(DashboardOptions? d)
    {
        if (d is null)
        {
            return;
        }
        if (d.Title is { } title && (Js.IsBlank(title) || title.Length > 200))
        {
            throw Bad("dashboard.title", "must be a non-empty string of at most 200 characters");
        }
        if (d.Theme is null)
        {
            return;
        }
        foreach (var key in d.Theme.Keys.Order(StringComparer.Ordinal))
        {
            if (!IsThemeKey(key))
            {
                throw Bad($"dashboard.theme.{key}", "is not a --zw- custom property name");
            }
            if (d.Theme[key] is not { } value || !IsThemeValue(value))
            {
                throw Bad(
                    $"dashboard.theme.{key}",
                    "must be a CSS value of at most 200 characters without ; { } < > \\ /* quotes or control characters");
            }
        }
    }

    private static RetentionOptions CheckRetention(RetentionOptions? v, Profile profile)
    {
        var result = new RetentionOptions();
        if (v is null)
        {
            return result;
        }
        result.RollupHourMonths = Months(v.RollupHourMonths, profile.RollupHour.RetentionMonths, "retention.rollupHourMonths");
        result.RollupDayMonths = Months(v.RollupDayMonths, profile.RollupDay.RetentionMonths, "retention.rollupDayMonths");
        if (v.RawDays is not null)
        {
            if (profile.RawRetention.IsDayClose)
            {
                throw Bad("retention.rawDays", "the profile keeps raw events only until day close");
            }
            result.RawDays = Months(v.RawDays, profile.RawRetention.Days, "retention.rawDays");
        }
        return result;
    }

    private static void CheckTrustProxy(TrustProxyOptions? t)
    {
        if (t is null)
        {
            return;
        }
        if (t.Hops is { } hops)
        {
            if (hops is < 1 or > 16)
            {
                throw Bad("trustProxy", "a hop count must be 1 to 16");
            }
            return;
        }
        NonEmptyList(t.Addresses, "trustProxy");
    }

    private static void CheckCollector(CollectorOptions? c, Profile profile)
    {
        if (c is null)
        {
            return;
        }
        if (c.Routes is not null && c.RoutesRule is not null)
        {
            throw Bad("collector.routes", "give either a list or a rule, not both");
        }
        if (c.Routes is not null)
        {
            NonEmptyList(c.Routes, "collector.routes");
        }
        if (profile.CollectorRoutesRequired && c.Routes is null && c.RoutesRule is null)
        {
            throw Bad("collector", "this profile accepts the collector only with collector.routes, the allow-list of routes");
        }
        if (c.Origins is not null)
        {
            NonEmptyList(c.Origins, "collector.origins");
        }
        foreach (var (key, n) in new[]
        {
            ("bodyLimit", c.BodyLimit),
            ("rateLimit", c.RateLimit),
            ("rateLimitPerAddress", c.RateLimitPerAddress),
        })
        {
            if (n < 1)
            {
                throw Bad($"collector.{key}", "must be a positive integer");
            }
        }
        if (c.BodyLimit > CollectMaxBodyLimit)
        {
            throw Bad("collector.bodyLimit", $"must be at most {Inv(CollectMaxBodyLimit)}");
        }
    }
}
