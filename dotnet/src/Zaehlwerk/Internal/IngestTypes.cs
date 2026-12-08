namespace Zaehlwerk.Internal;

/// <summary>The device class kept with an event.</summary>
internal enum Device
{
    Desktop,
    Mobile,
    Tablet,
}

/// <summary>What <see cref="Ingestor"/> reads for one view or event. It is the only place the IP address, user agent, user id and raw path are read.</summary>
internal sealed record IngestInput
{
    /// <summary>True for a view, false for a custom event.</summary>
    public required bool IsView { get; init; }

    /// <summary>The route template of a view, or null when no route matched.</summary>
    public string? Route { get; init; }

    /// <summary>The name of a custom event.</summary>
    public string? Name { get; init; }

    /// <summary>The props of a custom event, before the allow-list.</summary>
    public IReadOnlyDictionary<string, object?>? Props { get; init; }

    /// <summary>The <c>Referer</c> of a view.</summary>
    public string? Referrer { get; init; }

    /// <summary>The client address.</summary>
    public string? Ip { get; init; }

    /// <summary>The user agent.</summary>
    public string? UserAgent { get; init; }

    /// <summary>The user id.</summary>
    public string? UserId { get; init; }

    /// <summary>Milliseconds since the epoch.</summary>
    public required long At { get; init; }
}

/// <summary>What ingestion needs besides the input.</summary>
internal sealed record IngestContext(
    Profile Profile,
    string App,
    IReadOnlyDictionary<string, List<string>> Props,
    ISaltSource Salts,
    Func<string, string?>? Country);

/// <summary>The row stored for one event; null means "not recorded".</summary>
internal sealed record EventRow(
    long Ts,
    string App,
    string Kind,
    string Name,
    string? Props,
    string? Visitor,
    string? ReferrerHost,
    string? Country,
    string Device);

/// <summary>The event's day is closed: its salt is gone, so it is not recorded.</summary>
internal sealed class DayClosedException(string day) : ZaehlwerkException($"ingest: day {day} is closed")
{
    /// <summary>The closed day, <c>YYYY-MM-DD</c>.</summary>
    public string Day { get; } = day;
}

/// <summary>Where the daily salts come from.</summary>
internal interface ISaltSource
{
    /// <summary>32 random bytes for a UTC day (<c>YYYY-MM-DD</c>), or null when the day is closed: its salt is gone for good.</summary>
    Task<byte[]?> SaltForAsync(string day, CancellationToken ct = default);
}
