namespace Zaehlwerk;

/// <summary>What a visitor hash may be made from.</summary>
public enum IdentitySource
{
    /// <summary>The user id the application passes (<c>user_id</c>).</summary>
    UserId,

    /// <summary>The IP address and user agent (<c>ip_ua</c>).</summary>
    IpUa,
}

/// <summary>How long the visitor hash stays with the raw events.</summary>
public enum HashKept
{
    /// <summary>As long as the raw events are kept (<c>with_raw_events</c>).</summary>
    WithRawEvents,

    /// <summary>Until day close (<c>until_day_close</c>).</summary>
    UntilDayClose,
}

/// <summary>The smallest time unit a profile keeps.</summary>
public enum TimeResolution
{
    /// <summary>One hour.</summary>
    Hour,

    /// <summary>One day.</summary>
    Day,
}

/// <summary>Whether rows below k are shown without numbers or left out (decision 0007).</summary>
public enum SuppressedRows
{
    /// <summary>Shown without numbers (<c>show</c>).</summary>
    Show,

    /// <summary>Left out (<c>hide</c>).</summary>
    Hide,
}

/// <summary>How long raw events are kept: a number of days, or until day close.</summary>
public readonly record struct RawRetention
{
    private RawRetention(int days, bool dayClose)
    {
        Days = days;
        IsDayClose = dayClose;
    }

    /// <summary>Raw events are deleted at day close.</summary>
    public static RawRetention DayClose => new(0, true);

    /// <summary>The number of days; 0 when <see cref="IsDayClose"/>.</summary>
    public int Days { get; }

    /// <summary>Whether raw events are kept only until day close.</summary>
    public bool IsDayClose { get; }

    /// <summary>Raw events are kept for a number of days.</summary>
    public static RawRetention ForDays(int days) => new(days, false);
}

/// <summary>One kind of pre-aggregated figures.</summary>
/// <param name="Enabled">Whether they are kept.</param>
/// <param name="RetentionMonths">How long, in months.</param>
public sealed record Rollup(bool Enabled, int RetentionMonths);

/// <summary>Who may be identified and how long the hash is kept.</summary>
/// <param name="Identity">What the visitor hash is made from, in order of preference.</param>
/// <param name="HashKept">How long the hash is kept.</param>
public sealed record VisitorRule(IReadOnlyList<IdentitySource> Identity, HashKept HashKept);

/// <summary>The country rule.</summary>
/// <param name="Allowed">Whether the host may look a country up.</param>
/// <param name="Default">Whether it is on by default.</param>
public sealed record CountryRule(bool Allowed, bool Default);

/// <summary>The minimum group size k.</summary>
/// <param name="Default">The value used when the host sets none.</param>
/// <param name="Min">The least value the host may set.</param>
public sealed record KRule(int Default, int Min);

/// <summary>The access log rule.</summary>
/// <param name="Enabled">Whether it is on by default.</param>
/// <param name="Required">Whether the host may not turn it off.</param>
/// <param name="Exportable">Whether it can be exported.</param>
public sealed record AccessLogRule(bool Enabled, bool Required, bool Exportable);

/// <summary>One privacy profile, as in <c>spec/profiles.yaml</c>.</summary>
/// <param name="For">Who the profile is meant for.</param>
/// <param name="DeviceStorage">What is stored on the device: always <c>none</c>.</param>
/// <param name="Visitor">The visitor rule.</param>
/// <param name="ReferrerHost">Whether the referrer host is recorded.</param>
/// <param name="UtmSource">Whether <c>utm_source</c> is allowed.</param>
/// <param name="Country">The country rule.</param>
/// <param name="TimeResolution">The smallest time unit.</param>
/// <param name="RawRetention">How long raw events are kept.</param>
/// <param name="RollupHour">The hourly figures.</param>
/// <param name="RollupDay">The daily figures.</param>
/// <param name="K">The minimum group size.</param>
/// <param name="PerPersonViews">Whether a view may show one person: always false.</param>
/// <param name="AccessLog">The access log rule.</param>
/// <param name="EventsWithoutPersonAllowed">Whether the host may declare event names with no person behind them.</param>
/// <param name="CollectorRoutesRequired">Whether the collector needs a route allow-list.</param>
/// <param name="SuppressedRows">What happens to rows below k.</param>
public sealed record Profile(
    string For,
    string DeviceStorage,
    VisitorRule Visitor,
    bool ReferrerHost,
    bool UtmSource,
    CountryRule Country,
    TimeResolution TimeResolution,
    RawRetention RawRetention,
    Rollup RollupHour,
    Rollup RollupDay,
    KRule K,
    bool PerPersonViews,
    AccessLogRule AccessLog,
    bool EventsWithoutPersonAllowed,
    bool CollectorRoutesRequired,
    SuppressedRows SuppressedRows);
