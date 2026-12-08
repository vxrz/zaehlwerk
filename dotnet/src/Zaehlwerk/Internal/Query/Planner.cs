using System.Globalization;

namespace Zaehlwerk.Internal.Query;

/// <summary>A question the query layer does not answer: <c>invalid_question</c> or <c>not_allowed_by_profile</c>.</summary>
internal sealed class QueryRefusal(string code, string detail) : Exception(detail)
{
    public const string Invalid = "invalid_question";
    public const string Forbidden = "not_allowed_by_profile";

    public string Code { get; } = code;
}

/// <summary>What a question may use: the profile, the allow-listed prop keys, the country lookup and the module depth.</summary>
internal sealed record PlanRules(Profile Profile, IReadOnlySet<string> PropKeys, bool Country, int ModuleDepth = 1);

/// <summary>A checked question and the day-cells that answer it (port of <c>query/plan.ts</c>).</summary>
internal sealed record Plan(
    List<string> Metrics,
    // The question's dimensions, in the order asked.
    List<string> Dimensions,
    // The member each dimension reads, in the same order (route reads name).
    List<string> Columns,
    string? Granularity,
    // Inclusive list of UTC days.
    List<string> Days,
    // Sorted members the day-cells group by; joined with ',', the grouping key.
    List<string> Members,
    // Rows outside this scope are not part of the breakdown (kind = view for routes and modules).
    Dictionary<string, string> Scope,
    // Filter values, in the order set; they pick cells after suppression.
    List<KeyValuePair<string, string>> Filters);

/// <summary>
/// Checks a question against the shape rules and the profile. Questions arrive
/// as JSON trees (<see cref="JObject"/>, lists, strings, doubles, booleans and
/// null) from typed callers and, later, from HTTP, so every field is checked as
/// an untyped value, in the order and with the messages of the TypeScript SDK.
/// A key that is absent and a key holding null differ where they differ there:
/// <c>dimensions</c> and <c>filters</c> treat null as absent, <c>granularity</c> refuses it.
/// </summary>
internal static class Planner
{
    public const int MaxGrouped = 4;
    private const long DayMs = 86_400_000;
    private static readonly string[] MetricNames = ["events", "visitors", "visitor_days"];
    private static readonly string[] BaseDimensions = ["kind", "name", "route", "module", "referrer_host", "country", "device"];

    private static QueryRefusal Invalid(string detail) => new(QueryRefusal.Invalid, detail);

    private static QueryRefusal Forbidden(string detail) => new(QueryRefusal.Forbidden, detail);

    /// <summary>The members a question dimension stands for.</summary>
    public static List<string> MembersOf(string dim, int moduleDepth = 1) => dim switch
    {
        "route" => ["kind", "name"],
        "module" => ["kind", ModuleMember(moduleDepth)],
        _ => [dim],
    };

    private static string ColumnOf(string dim, int moduleDepth) => dim switch
    {
        "route" => "name",
        "module" => ModuleMember(moduleDepth),
        _ => dim,
    };

    /// <summary>The grouping member that holds modules of this depth (<c>module.2</c>).</summary>
    public static string ModuleMember(int depth) => $"module.{depth.ToString(CultureInfo.InvariantCulture)}";

    /// <summary>The dimensions a question may use under these rules, in a fixed order.</summary>
    public static List<string> AllowedDimensions(PlanRules rules)
    {
        var result = BaseDimensions.Where(d => d switch
        {
            "referrer_host" => rules.Profile.ReferrerHost,
            "country" => rules.Profile.Country.Allowed && rules.Country,
            _ => true,
        }).ToList();
        // JavaScript sorts strings by UTF-16 code unit, as ordinal comparison does.
        result.AddRange(rules.PropKeys.Order(StringComparer.Ordinal).Select(k => $"prop.{k}"));
        return result;
    }

    private static string CheckDimension(object? dim, PlanRules rules)
    {
        if (dim is not string d)
        {
            throw Invalid("a dimension must be a string");
        }
        if (PropKey(d) is { } key)
        {
            return rules.PropKeys.Contains(key) ? d : throw Forbidden($"{d} is not an allow-listed prop");
        }
        if (!BaseDimensions.Contains(d))
        {
            throw Invalid($"unknown dimension {d}");
        }
        if (d == "referrer_host" && !rules.Profile.ReferrerHost)
        {
            throw Forbidden("the profile keeps no referrer");
        }
        if (d == "country" && !(rules.Profile.Country.Allowed && rules.Country))
        {
            throw Forbidden("country is not collected");
        }
        return d;
    }

    /// <summary>The key of <c>prop.&lt;key&gt;</c> as <c>/^prop\.(.+)$/</c> reads it: <c>.</c> stops at a line terminator.</summary>
    private static string? PropKey(string dim)
    {
        if (!dim.StartsWith("prop.", StringComparison.Ordinal) || dim.Length == 5)
        {
            return null;
        }
        var key = dim[5..];
        return key.Any(c => c is '\n' or '\r' or '\u2028' or '\u2029') ? null : key;
    }

    /// <summary>Validates a question; throws <see cref="QueryRefusal"/>.</summary>
    public static Plan Make(object? question, PlanRules rules)
    {
        // An array is an object without these keys in JavaScript.
        var q = question switch
        {
            JObject o => o,
            List<object?> => new JObject(),
            _ => throw Invalid("a question must be an object"),
        };

        if (q["metrics"] is not List<object?> askedMetrics || askedMetrics.Count == 0)
        {
            throw Invalid("metrics must be a non-empty list");
        }
        var metricValues = Unique(askedMetrics);
        foreach (var m in metricValues)
        {
            if (m is not string s || !MetricNames.Contains(s))
            {
                throw Invalid($"unknown metric {Js.Stringify(m)}");
            }
        }
        var metrics = metricValues.Cast<string>().ToList();

        var askedDimensions = q["dimensions"] ?? new List<object?>();
        if (askedDimensions is not List<object?> dimensionList)
        {
            throw Invalid("dimensions must be a list");
        }
        var dimensions = Unique(dimensionList).Select(d => CheckDimension(d, rules)).ToList();
        if (dimensions.Count > 2)
        {
            throw Invalid("at most two dimensions");
        }

        string? granularity = null;
        if (q.Has("granularity"))
        {
            granularity = q["granularity"] is "hour" or "day" ? (string)q["granularity"]! : throw Invalid("granularity must be hour or day");
        }
        if (granularity == "hour")
        {
            if (rules.Profile.TimeResolution != TimeResolution.Hour || !rules.Profile.RollupHour.Enabled)
            {
                throw Forbidden("the profile answers per day at most");
            }
            if (metrics.Any(m => m != "events"))
            {
                throw Invalid("hour buckets answer events only");
            }
        }

        if (q["period"] is not JObject period
            || period["from"] is not string from
            || period["to"] is not string to
            || !IsDayShape(from)
            || !IsDayShape(to))
        {
            throw Invalid("period needs from and to as YYYY-MM-DD");
        }
        var days = DaysOf(from, to);
        if (metrics.Contains("visitors") && granularity != "day" && days.Count > 1)
        {
            throw Invalid("visitors needs one-day buckets; use visitor_days");
        }

        var scope = new Dictionary<string, string>(StringComparer.Ordinal);
        var filters = new List<KeyValuePair<string, string>>();
        void Filter(string m, string v)
        {
            var at = filters.FindIndex(f => f.Key == m);
            if (at >= 0)
            {
                if (filters[at].Value != v)
                {
                    throw Invalid($"conflicting filters on {m}");
                }
                return;
            }
            filters.Add(new(m, v));
        }
        var depth = rules.ModuleDepth;
        var members = new List<string>();
        void Member(string m)
        {
            if (!members.Contains(m))
            {
                members.Add(m);
            }
        }
        foreach (var d in dimensions)
        {
            MembersOf(d, depth).ForEach(Member);
        }
        if (dimensions.Contains("route") || dimensions.Contains("module"))
        {
            scope["kind"] = "view";
        }
        var askedFilters = q["filters"] ?? new JObject();
        if (askedFilters is not JObject filterObject)
        {
            throw Invalid("filters must map dimensions to values");
        }
        foreach (var dim in Js.PropertyOrder(filterObject.Keys))
        {
            var values = filterObject[dim];
            CheckDimension(dim, rules);
            if (values is not List<object?> { Count: 1 } one || one[0] is not string value)
            {
                throw Invalid($"filter {dim} must hold exactly one value");
            }
            if (dim == "route")
            {
                Member("kind");
                Member("name");
                scope["kind"] = "view";
                Filter("name", value);
            }
            else if (dim == "module")
            {
                Member("kind");
                Member(ModuleMember(depth));
                scope["kind"] = "view";
                Filter(ModuleMember(depth), value);
            }
            else
            {
                Member(dim);
                Filter(dim, value);
            }
        }
        bool Has(string d) => dimensions.Contains(d) || filterObject.Has(d);
        if (Has("route") && Has("kind"))
        {
            throw Invalid("route already means kind = view; ask for one of them");
        }
        if (Has("module") && (Has("route") || Has("name") || Has("kind")))
        {
            throw Invalid("module already means kind = view and comes from the route; ask for one of them");
        }
        if (members.Count > MaxGrouped)
        {
            throw Invalid($"a question may group by at most {MaxGrouped.ToString(CultureInfo.InvariantCulture)} dimensions");
        }

        members.Sort(DayCloseJob.CompareBytes);
        return new Plan(
            metrics,
            dimensions,
            [.. dimensions.Select(d => ColumnOf(d, depth))],
            granularity,
            days,
            members,
            scope,
            filters);
    }

    /// <summary>
    /// <c>[...new Set(values)]</c>: first occurrences, in order. Strings, numbers
    /// and booleans match by value (NaN matches NaN, 0 matches -0), lists and
    /// objects only themselves.
    /// </summary>
    private static List<object?> Unique(List<object?> values)
    {
        var result = new List<object?>();
        foreach (var v in values)
        {
            if (!result.Any(seen => SameValueZero(seen, v)))
            {
                result.Add(v);
            }
        }
        return result;
    }

    private static bool SameValueZero(object? a, object? b) => (a, b) switch
    {
        (null, null) => true,
        (string x, string y) => x == y,
        (double x, double y) => x == y || (double.IsNaN(x) && double.IsNaN(y)),
        (bool x, bool y) => x == y,
        _ => ReferenceEquals(a, b),
    };

    /// <summary><c>/^\d{4}-\d{2}-\d{2}$/</c>: ASCII digits, nothing after.</summary>
    private static bool IsDayShape(string s) =>
        s.Length == 10 && s[4] == '-' && s[7] == '-' && s.Where((c, i) => i is not (4 or 7)).All(char.IsAsciiDigit);

    /// <summary>The day number since 1970-01-01 of a <c>YYYY-MM-DD</c> that is a real date of years 0 to 9999, else null.</summary>
    public static long? DayNumber(string day)
    {
        if (!IsDayShape(day))
        {
            return null;
        }
        var y = int.Parse(day.AsSpan(0, 4), CultureInfo.InvariantCulture);
        var m = int.Parse(day.AsSpan(5, 2), CultureInfo.InvariantCulture);
        var d = int.Parse(day.AsSpan(8, 2), CultureInfo.InvariantCulture);
        if (m is < 1 or > 12 || d < 1 || d > DaysInMonth(y, m))
        {
            return null;
        }
        // Howard Hinnant's days_from_civil, for the proleptic Gregorian calendar JavaScript's Date uses.
        long yy = m <= 2 ? y - 1 : y;
        var era = (yy >= 0 ? yy : yy - 399) / 400;
        var yoe = yy - (era * 400);
        var doy = ((153 * (m + (m > 2 ? -3 : 9))) + 2) / 5 + d - 1;
        var doe = (yoe * 365) + (yoe / 4) - (yoe / 100) + doy;
        return (era * 146097) + doe - 719468;
    }

    /// <summary><c>YYYY-MM-DD</c> of a day number since 1970-01-01 (years 0 to 9999).</summary>
    public static string CivilDay(long z)
    {
        z += 719468;
        var era = (z >= 0 ? z : z - 146096) / 146097;
        var doe = z - (era * 146097);
        var yoe = (doe - (doe / 1460) + (doe / 36524) - (doe / 146096)) / 365;
        var doy = doe - ((365 * yoe) + (yoe / 4) - (yoe / 100));
        var mp = ((5 * doy) + 2) / 153;
        var d = doy - (((153 * mp) + 2) / 5) + 1;
        var m = mp + (mp < 10 ? 3 : -9);
        var y = yoe + (era * 400) + (m <= 2 ? 1 : 0);
        return string.Create(CultureInfo.InvariantCulture, $"{y:0000}-{m:00}-{d:00}");
    }

    /// <summary>Milliseconds UTC at the start of a day number.</summary>
    public static long DayStartMs(long dayNumber) => dayNumber * DayMs;

    private static int DaysInMonth(int y, int m) => m switch
    {
        2 => (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)) ? 29 : 28,
        4 or 6 or 9 or 11 => 30,
        _ => 31,
    };

    private static List<string> DaysOf(string from, string to)
    {
        var start = DayNumber(from);
        var end = DayNumber(to);
        if (start is null || end is null || start > end)
        {
            throw Invalid("period.from must be a date on or before period.to");
        }
        var result = new List<string>();
        for (var z = start.Value; z <= end.Value; z++)
        {
            result.Add(CivilDay(z));
        }
        return result;
    }
}
