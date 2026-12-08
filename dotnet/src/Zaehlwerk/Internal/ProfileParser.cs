using System.Globalization;

namespace Zaehlwerk.Internal;

/// <summary>The spec's names of the profile enums, as in <c>profiles.json</c> and the description.</summary>
internal static class Wire
{
    public static string Name(IdentitySource v) => v == IdentitySource.UserId ? "user_id" : "ip_ua";

    public static string Name(HashKept v) => v == HashKept.WithRawEvents ? "with_raw_events" : "until_day_close";

    public static string Name(TimeResolution v) => v == TimeResolution.Hour ? "hour" : "day";

    public static string Name(SuppressedRows v) => v == SuppressedRows.Show ? "show" : "hide";
}

/// <summary>
/// Reads and checks a profile from the tree of <c>profiles.json</c> (or of a
/// custom profile merged over a built-in one), in the order the TypeScript
/// SDK checks, and applies the consistency rules of decision 0009. Keys are
/// visited in UTF-16 order, so the first error is the same on every run.
/// </summary>
internal static class ProfileParser
{
    /// <summary>The fields of a profile, as in <c>spec/profiles.yaml</c>.</summary>
    public static readonly string[] Fields =
    [
        "for", "device_storage", "visitor", "referrer_host", "utm_source", "country",
        "time_resolution", "raw_retention", "rollups", "k", "per_person_views",
        "access_log", "events_without_person", "collector", "query",
    ];

    private static readonly (string Name, string[] Keys)[] Nested =
    [
        ("visitor", ["identity", "hash_kept"]),
        ("country", ["allowed", "default"]),
        ("rollups", ["hour", "day"]),
        ("k", ["default", "min"]),
        ("access_log", ["enabled", "required", "exportable"]),
        ("events_without_person", ["allowed"]),
        ("collector", ["routes_required"]),
        ("query", ["suppressed_rows"]),
    ];

    public static ProfileException Fail(string path, string expected) => new(path, expected);

    /// <summary>Refuses keys a mapping does not know, so a typo cannot pass silently.</summary>
    public static void Only(JObject o, string[] allowed, string path)
    {
        foreach (var key in o.Keys.Order(StringComparer.Ordinal))
        {
            if (!allowed.Contains(key, StringComparer.Ordinal))
            {
                throw Fail($"{path}.{key}", "a known field");
            }
        }
    }

    public static JObject Obj(object? v, string path) =>
        v as JObject ?? throw Fail(path, "a mapping");

    public static string Str(object? v, string path) =>
        v as string ?? throw Fail(path, "a string");

    private static bool Bool(object? v, string path) =>
        v is bool b ? b : throw Fail(path, "a boolean");

    private static int Int(object? v, string path)
    {
        if (v is double d && d >= 0 && d == Math.Floor(d) && d <= int.MaxValue)
        {
            return (int)d;
        }
        throw Fail(path, "a non-negative integer");
    }

    private static T OneOf<T>(object? v, string path, (string Name, T Value)[] allowed)
    {
        foreach (var (name, value) in allowed)
        {
            if (v is string s && s == name)
            {
                return value;
            }
        }
        throw Fail(path, "one of " + string.Join(", ", allowed.Select(a => a.Name)));
    }

    private static Rollup ReadRollup(object? v, string path)
    {
        var o = Obj(v, path);
        return new Rollup(
            Bool(o["enabled"], $"{path}.enabled"),
            Int(o["retention_months"], $"{path}.retention_months"));
    }

    /// <summary>Reads and checks one profile; <paramref name="p"/> is its path in messages.</summary>
    public static Profile Parse(object? v, string p)
    {
        var o = Obj(v, p);
        Only(o, Fields, p);
        var visitor = Obj(o["visitor"], $"{p}.visitor");
        var identity = visitor["identity"] as List<object?> ?? throw Fail($"{p}.visitor.identity", "a list");
        var country = Obj(o["country"], $"{p}.country");
        var rollups = Obj(o["rollups"], $"{p}.rollups");
        var k = Obj(o["k"], $"{p}.k");
        var log = Obj(o["access_log"], $"{p}.access_log");
        var withoutPerson = Obj(o["events_without_person"], $"{p}.events_without_person");
        var collector = Obj(o["collector"], $"{p}.collector");
        var query = Obj(o["query"], $"{p}.query");

        var forText = Str(o["for"], $"{p}.for");
        var deviceStorage = OneOf(o["device_storage"], $"{p}.device_storage", [("none", "none")]);
        var ids = identity
            .Select((s, i) => OneOf(
                s,
                $"{p}.visitor.identity[{i.ToString(CultureInfo.InvariantCulture)}]",
                [("user_id", IdentitySource.UserId), ("ip_ua", IdentitySource.IpUa)]))
            .ToList();
        var hashKept = OneOf(
            visitor["hash_kept"],
            $"{p}.visitor.hash_kept",
            [("with_raw_events", HashKept.WithRawEvents), ("until_day_close", HashKept.UntilDayClose)]);
        var referrerHost = Bool(o["referrer_host"], $"{p}.referrer_host");
        var utmSource = Bool(o["utm_source"], $"{p}.utm_source");
        var countryAllowed = Bool(country["allowed"], $"{p}.country.allowed");
        var countryDefault = Bool(country["default"], $"{p}.country.default");
        var time = OneOf(
            o["time_resolution"],
            $"{p}.time_resolution",
            [("hour", TimeResolution.Hour), ("day", TimeResolution.Day)]);
        var raw = o["raw_retention"] is "day_close"
            ? RawRetention.DayClose
            : RawRetention.ForDays(Int(o["raw_retention"], $"{p}.raw_retention"));
        var hour = ReadRollup(rollups["hour"], $"{p}.rollups.hour");
        var day = ReadRollup(rollups["day"], $"{p}.rollups.day");
        var kDefault = Int(k["default"], $"{p}.k.default");
        var kMin = Int(k["min"], $"{p}.k.min");
        var perPerson = Bool(o["per_person_views"], $"{p}.per_person_views");
        var logEnabled = Bool(log["enabled"], $"{p}.access_log.enabled");
        var logRequired = Bool(log["required"], $"{p}.access_log.required");
        var logExportable = Bool(log["exportable"], $"{p}.access_log.exportable");
        var noPerson = Bool(withoutPerson["allowed"], $"{p}.events_without_person.allowed");
        var routesRequired = Bool(collector["routes_required"], $"{p}.collector.routes_required");
        var suppressed = OneOf(
            query["suppressed_rows"],
            $"{p}.query.suppressed_rows",
            [("show", SuppressedRows.Show), ("hide", SuppressedRows.Hide)]);

        var profile = new Profile(
            forText,
            deviceStorage,
            new VisitorRule(ids, hashKept),
            referrerHost,
            utmSource,
            new CountryRule(countryAllowed, countryDefault),
            time,
            raw,
            hour,
            day,
            new KRule(kDefault, kMin),
            perPerson,
            new AccessLogRule(logEnabled, logRequired, logExportable),
            noPerson,
            routesRequired,
            suppressed);
        Consistent(profile, o, p);
        return profile;
    }

    /// <summary>
    /// The rules every profile meets, built-in or custom (spec "Custom
    /// profiles", decision 0009): the technical guarantees, and fields that agree.
    /// </summary>
    private static void Consistent(Profile profile, JObject o, string p)
    {
        foreach (var (name, keys) in Nested)
        {
            Only((JObject)o[name]!, keys, $"{p}.{name}");
        }
        foreach (var r in new[] { "hour", "day" })
        {
            Only((JObject)((JObject)o["rollups"]!)[r]!, ["enabled", "retention_months"], $"{p}.rollups.{r}");
        }
        if (profile.PerPersonViews)
        {
            throw Fail($"{p}.per_person_views", "false: no profile shows one person");
        }
        var ids = profile.Visitor.Identity;
        if (ids.Count == 0 || ids.Distinct().Count() != ids.Count)
        {
            throw Fail($"{p}.visitor.identity", "a non-empty list without repeats");
        }
        if (profile.K.Min < 1)
        {
            throw Fail($"{p}.k.min", "at least 1");
        }
        if (profile.K.Default < profile.K.Min)
        {
            throw Fail($"{p}.k.default", $"at least k.min ({profile.K.Min.ToString(CultureInfo.InvariantCulture)})");
        }
        if (!profile.RawRetention.IsDayClose && profile.RawRetention.Days < 1)
        {
            throw Fail($"{p}.raw_retention", "at least 1 day, or day_close");
        }
        if (!profile.RollupDay.Enabled)
        {
            throw Fail($"{p}.rollups.day.enabled", "true: answers come from daily figures");
        }
        if (profile.RollupHour.Enabled && profile.RollupHour.RetentionMonths < 1)
        {
            throw Fail($"{p}.rollups.hour.retention_months", "at least 1");
        }
        if (profile.RollupDay.Enabled && profile.RollupDay.RetentionMonths < 1)
        {
            throw Fail($"{p}.rollups.day.retention_months", "at least 1");
        }
        if (profile.RollupHour.Enabled && profile.TimeResolution != TimeResolution.Hour)
        {
            throw Fail($"{p}.rollups.hour.enabled", "false when time_resolution is day");
        }

        // Day close would delete raw events an hourly rollup may not have read.
        if (profile.RollupHour.Enabled && profile.RawRetention.IsDayClose)
        {
            throw Fail($"{p}.rollups.hour.enabled", "false when raw_retention is day_close");
        }
        if (profile.Country.Default && !profile.Country.Allowed)
        {
            throw Fail($"{p}.country.default", "false when country.allowed is false");
        }
        if ((profile.AccessLog.Required || profile.AccessLog.Exportable) && !profile.AccessLog.Enabled)
        {
            throw Fail($"{p}.access_log.enabled", "true when the log is required or exportable");
        }
    }

    /// <summary>A profile as the tree of <c>profiles.json</c> holds it.</summary>
    public static JObject ToTree(Profile p) => new()
    {
        ["for"] = p.For,
        ["device_storage"] = p.DeviceStorage,
        ["visitor"] = new JObject
        {
            ["identity"] = p.Visitor.Identity.Select(i => (object?)Wire.Name(i)).ToList(),
            ["hash_kept"] = Wire.Name(p.Visitor.HashKept),
        },
        ["referrer_host"] = p.ReferrerHost,
        ["utm_source"] = p.UtmSource,
        ["country"] = new JObject { ["allowed"] = p.Country.Allowed, ["default"] = p.Country.Default },
        ["time_resolution"] = Wire.Name(p.TimeResolution),
        ["raw_retention"] = p.RawRetention.IsDayClose ? "day_close" : (double)p.RawRetention.Days,
        ["rollups"] = new JObject
        {
            ["hour"] = RollupTree(p.RollupHour),
            ["day"] = RollupTree(p.RollupDay),
        },
        ["k"] = new JObject { ["default"] = (double)p.K.Default, ["min"] = (double)p.K.Min },
        ["per_person_views"] = p.PerPersonViews,
        ["access_log"] = new JObject
        {
            ["enabled"] = p.AccessLog.Enabled,
            ["required"] = p.AccessLog.Required,
            ["exportable"] = p.AccessLog.Exportable,
        },
        ["events_without_person"] = new JObject { ["allowed"] = p.EventsWithoutPersonAllowed },
        ["collector"] = new JObject { ["routes_required"] = p.CollectorRoutesRequired },
        ["query"] = new JObject { ["suppressed_rows"] = Wire.Name(p.SuppressedRows) },
    };

    private static JObject RollupTree(Rollup r) => new()
    {
        ["enabled"] = r.Enabled,
        ["retention_months"] = (double)r.RetentionMonths,
    };
}
