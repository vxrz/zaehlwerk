using Zaehlwerk.Internal;

namespace Zaehlwerk;

/// <summary>Which routes the browser beacon accepts.</summary>
public enum CollectorRoutesKind
{
    /// <summary>The collector is off (<c>null</c> in the JSON).</summary>
    Off,

    /// <summary>A list of route templates.</summary>
    List,

    /// <summary>A rule the host provides (<c>host_rule</c>).</summary>
    HostRule,

    /// <summary>Any route template (<c>any</c>).</summary>
    Any,
}

/// <summary>Which routes the browser beacon accepts.</summary>
/// <param name="Kind">The kind of rule.</param>
/// <param name="List">The sorted route templates when <paramref name="Kind"/> is <see cref="CollectorRoutesKind.List"/>.</param>
public sealed record CollectorRoutes(CollectorRoutesKind Kind, IReadOnlyList<string> List);

/// <summary>The profile as the description shows it.</summary>
/// <param name="Id">The built-in id or earlier name as the host wrote it, or the custom profile's id.</param>
/// <param name="For">Who the profile is meant for.</param>
/// <param name="Custom">Whether the host defined the profile.</param>
/// <param name="Extends">The built-in profile a custom profile extends, as written, or null.</param>
public sealed record ProfileDescription(string Id, string For, bool Custom, string? Extends);

/// <summary>The browser beacon.</summary>
/// <param name="Enabled">Whether the collector is on.</param>
/// <param name="Routes">Which routes it accepts.</param>
/// <param name="RoutesRequired">Whether the profile requires a route allow-list.</param>
/// <param name="Origins">The sorted origins allowed besides the same origin.</param>
public sealed record CollectorDescription(
    bool Enabled,
    CollectorRoutes Routes,
    bool RoutesRequired,
    IReadOnlyList<string> Origins);

/// <summary>What counts as a page view.</summary>
/// <param name="Server">Server page views: <c>html</c>, <c>all</c>, <c>none</c> or <c>host_rule</c>.</param>
/// <param name="ExcludedRoutes">The sorted routes never recorded.</param>
/// <param name="Collector">The browser beacon.</param>
public sealed record PageViewsDescription(
    string Server,
    IReadOnlyList<string> ExcludedRoutes,
    CollectorDescription Collector);

/// <summary>Which optional fields are recorded.</summary>
/// <param name="Time">The time unit events are truncated to.</param>
/// <param name="ReferrerHost">Whether the referrer host is recorded.</param>
/// <param name="Country">Whether the country is recorded.</param>
public sealed record FieldsDescription(TimeResolution Time, bool ReferrerHost, bool Country);

/// <summary>How a visitor is told apart.</summary>
/// <param name="Identity">What the daily hash is made from, in order of preference.</param>
/// <param name="HashKept">How long the hash is kept.</param>
public sealed record VisitorDescription(IReadOnlyList<IdentitySource> Identity, HashKept HashKept);

/// <summary>The events the host declares.</summary>
/// <param name="Declared">The sorted declared names.</param>
/// <param name="Props">The sorted allowed keys per event name, in order of name.</param>
/// <param name="WithoutPerson">The sorted names with no person behind them; empty when there are none.</param>
public sealed record EventsDescription(
    IReadOnlyList<string> Declared,
    IReadOnlyDictionary<string, IReadOnlyList<string>> Props,
    IReadOnlyList<string> WithoutPerson);

/// <summary>How long data is kept, and who runs the jobs.</summary>
/// <param name="RawEvents">How long raw events are kept.</param>
/// <param name="RollupHourMonths">Months of hourly figures, or null when they are not kept.</param>
/// <param name="RollupDayMonths">Months of daily figures, or null when they are not kept.</param>
/// <param name="Jobs"><c>auto</c>, <c>manual</c> or <c>host_driver</c>.</param>
public sealed record RetentionDescription(
    RawRetention RawEvents,
    int? RollupHourMonths,
    int? RollupDayMonths,
    string Jobs);

/// <summary>What answers show.</summary>
/// <param name="TimeResolution">The smallest time unit of an answer.</param>
/// <param name="K">The minimum group size in force.</param>
/// <param name="KDefault">The profile's default.</param>
/// <param name="KMin">The profile's minimum.</param>
/// <param name="RowsBelowK">What happens to rows below k.</param>
/// <param name="PerPersonViews">Whether a view shows one person.</param>
/// <param name="MaxPeriodDays">The longest period one question covers.</param>
public sealed record AnswersDescription(
    TimeResolution TimeResolution,
    int K,
    int KDefault,
    int KMin,
    SuppressedRows RowsBelowK,
    bool PerPersonViews,
    int MaxPeriodDays);

/// <summary>Who may ask, and what is logged.</summary>
/// <param name="LogEnabled">Whether the access log is on.</param>
/// <param name="LogRequired">Whether the profile requires it.</param>
/// <param name="LogExportable">Whether it can be exported.</param>
public sealed record AccessDescription(bool LogEnabled, bool LogRequired, bool LogExportable);

/// <summary>
/// What one configuration records, keeps, shows and refuses (spec "Compliance
/// description"). Plain data, the same in every SDK; <see cref="ToJson"/>
/// writes it exactly as the other SDKs do.
/// </summary>
/// <param name="App">The application's name.</param>
/// <param name="Profile">The profile.</param>
/// <param name="PageViews">What counts as a page view.</param>
/// <param name="Fields">Which optional fields are recorded.</param>
/// <param name="Visitor">How a visitor is told apart.</param>
/// <param name="Events">The declared events.</param>
/// <param name="Retention">How long data is kept.</param>
/// <param name="Answers">What answers show.</param>
/// <param name="Access">Who may ask, and what is logged.</param>
/// <param name="NeverRecorded">The names of what is never recorded.</param>
/// <param name="HostClock">Whether times come from the host's clock.</param>
/// <param name="SoftwareVersion">The version of this SDK; not part of the fingerprint.</param>
/// <param name="Fingerprint"><c>sha256:</c> and the hash of the description without the software.</param>
public sealed record ComplianceDescription(
    string App,
    ProfileDescription Profile,
    PageViewsDescription PageViews,
    FieldsDescription Fields,
    VisitorDescription Visitor,
    EventsDescription Events,
    RetentionDescription Retention,
    AnswersDescription Answers,
    AccessDescription Access,
    IReadOnlyList<string> NeverRecorded,
    bool HostClock,
    string SoftwareVersion,
    string Fingerprint)
{
    /// <summary>
    /// The description as JSON, written exactly as the TypeScript SDK's
    /// <c>JSON.stringify</c> does: no indentation, keys in the same order.
    /// </summary>
    public string ToJson()
    {
        var o = Body();
        o["software"] = new JObject { ["name"] = "zaehlwerk", ["version"] = SoftwareVersion };
        o["fingerprint"] = Fingerprint;
        return Js.Stringify(o);
    }

    /// <summary>The description without <c>software</c> and <c>fingerprint</c>: what the fingerprint covers.</summary>
    internal JObject Body()
    {
        var o = new JObject { ["format"] = 1, ["app"] = App };

        var profile = new JObject { ["id"] = Profile.Id, ["for"] = Profile.For };
        if (Profile.Custom)
        {
            profile["custom"] = true;
        }
        if (Profile.Extends is not null)
        {
            profile["extends"] = Profile.Extends;
        }
        profile["weakening_refused"] = true;
        o["profile"] = profile;

        var collector = PageViews.Collector;
        o["page_views"] = new JObject
        {
            ["name"] = "route_template",
            ["server"] = PageViews.Server,
            ["excluded_routes"] = Strings(PageViews.ExcludedRoutes),
            ["bots"] = "excluded",
            ["collector"] = new JObject
            {
                ["enabled"] = collector.Enabled,
                ["routes"] = collector.Routes.Kind switch
                {
                    CollectorRoutesKind.List => Strings(collector.Routes.List),
                    CollectorRoutesKind.HostRule => "host_rule",
                    CollectorRoutesKind.Any => "any",
                    _ => null,
                },
                ["routes_required"] = collector.RoutesRequired,
                ["origins"] = Strings(collector.Origins),
            },
        };

        o["fields"] = new JObject
        {
            ["time"] = Wire.Name(Fields.Time),
            ["kind_and_name"] = true,
            ["props"] = "allow_listed",
            ["visitor_hash"] = true,
            ["referrer_host"] = Fields.ReferrerHost,

            // No SDK records utm_source yet, whatever the profile allows; when
            // one does, this and never_recorded follow the profile.
            ["utm_source"] = false,
            ["country"] = Fields.Country,
            ["device_class"] = true,
        };

        o["visitor"] = new JObject
        {
            ["identity"] = Visitor.Identity.Select(i => (object?)Wire.Name(i)).ToList(),
            ["hash"] = "sha256_daily_salt",
            ["hash_kept"] = Wire.Name(Visitor.HashKept),
            ["salt_kept"] = "until_day_close",
            ["linkable_across_days"] = false,
            ["device_storage"] = "none",
        };

        var props = new JObject();
        foreach (var (name, keys) in Events.Props)
        {
            props[name] = Strings(keys);
        }
        var events = new JObject
        {
            ["declared"] = Strings(Events.Declared),
            ["props"] = props,
            ["other_names"] = "recorded_without_props",
            ["other_props"] = "dropped",
        };
        if (Events.WithoutPerson.Count > 0)
        {
            events["without_person"] = Strings(Events.WithoutPerson);
        }
        o["events"] = events;

        o["retention"] = new JObject
        {
            ["raw_events"] = Retention.RawEvents.IsDayClose
                ? "day_close"
                : new JObject { ["days"] = Retention.RawEvents.Days },
            ["rollup_hour_months"] = Retention.RollupHourMonths is { } h ? h : false,
            ["rollup_day_months"] = Retention.RollupDayMonths is { } d ? d : false,
            ["access_log"] = "host",
            ["jobs"] = Retention.Jobs,
        };

        o["answers"] = new JObject
        {
            ["time_resolution"] = Wire.Name(Answers.TimeResolution),
            ["k"] = new JObject { ["value"] = Answers.K, ["default"] = Answers.KDefault, ["min"] = Answers.KMin },
            ["rows_below_k"] = Answers.RowsBelowK == SuppressedRows.Hide ? "left_out" : "shown_without_numbers",
            ["per_person_views"] = Answers.PerPersonViews,
            ["max_period_days"] = Answers.MaxPeriodDays,
            ["visitors_across_days"] = "visitor_days",
        };

        o["access"] = new JObject
        {
            ["authorize"] = "host_callback",
            ["actor"] = "host_id_or_anonymous",
            ["access_log"] = new JObject
            {
                ["enabled"] = Access.LogEnabled,
                ["required"] = Access.LogRequired,
                ["exportable"] = Access.LogExportable,
            },
            ["access_log_entry"] = Strings(["at", "app", "actor", "action", "question", "outcome"]),
        };

        o["never_recorded"] = Strings(NeverRecorded);
        if (HostClock)
        {
            o["clock"] = "host";
        }
        return o;
    }

    private static List<object?> Strings(IEnumerable<string> list) => [.. list];
}
