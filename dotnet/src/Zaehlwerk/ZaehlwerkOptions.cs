namespace Zaehlwerk;

/// <summary>Which server requests count as page views.</summary>
public enum ViewsMode
{
    /// <summary>Responses that are HTML pages (<c>html</c>, the default).</summary>
    Html,

    /// <summary>Every request that matches a route (<c>all</c>).</summary>
    All,

    /// <summary>No server page views (<c>none</c>).</summary>
    None,
}

/// <summary>What happens to requests from known bots.</summary>
public enum BotsMode
{
    /// <summary>They are not recorded (<c>exclude</c>, the default).</summary>
    Exclude,

    /// <summary>They are counted apart. Not available yet; the configuration is refused.</summary>
    Separate,
}

/// <summary>Who runs deletion and day close.</summary>
public enum JobsMode
{
    /// <summary>The SDK runs them in the application (<c>auto</c>, the default).</summary>
    Auto,

    /// <summary>The application calls them itself, at least once a day (<c>manual</c>).</summary>
    Manual,
}

/// <summary>The language of the dashboard and of the compliance document.</summary>
public enum Locale
{
    /// <summary>English (<c>en</c>).</summary>
    En,

    /// <summary>German (<c>de</c>).</summary>
    De,
}

/// <summary>A finished server request, as an adapter passes it to a views rule.</summary>
/// <param name="Method">The HTTP method.</param>
/// <param name="Route">The matched route template with <c>:name</c> parameters, or null.</param>
/// <param name="Status">The response status.</param>
/// <param name="ContentType">The response's <c>Content-Type</c>, or null.</param>
public sealed record RecordInput(string Method, string? Route, int Status, string? ContentType);

/// <summary>
/// A job system the host runs deletion and day close in, for example a
/// workflow engine. Setting one makes the description say <c>host_driver</c>.
/// The SDK then starts no scheduler and runs no catch-up of its own; the host
/// calls <see cref="ZaehlwerkService.RunJobsAsync"/> (a request that finds day
/// close overdue still runs the jobs). The interface has no members that hand
/// jobs over yet.
/// </summary>
public interface IJobsDriver
{
    /// <summary>Which job system it is, for messages.</summary>
    string Name { get; }
}

/// <summary>Retention overrides. A value can only shorten the profile's.</summary>
public sealed class RetentionOptions
{
    /// <summary>Months to keep hourly figures (<c>retention.rollupHourMonths</c>).</summary>
    public int? RollupHourMonths { get; set; }

    /// <summary>Months to keep daily figures (<c>retention.rollupDayMonths</c>).</summary>
    public int? RollupDayMonths { get; set; }

    /// <summary>Days to keep raw events (<c>retention.rawDays</c>).</summary>
    public int? RawDays { get; set; }
}

/// <summary>How deep route templates are grouped into modules (<c>modules</c>).</summary>
public sealed class ModulesOptions
{
    /// <summary>The depth, 1 to 8; the default is 1.</summary>
    public int Depth { get; set; } = 1;
}

/// <summary>Which routes are never recorded (<c>routes</c>).</summary>
public sealed class RoutesOptions
{
    /// <summary>Templates, or prefixes ending in <c>*</c>.</summary>
    public IReadOnlyList<string>? Exclude { get; set; }
}

/// <summary>Which proxies the SDK trusts for the client address (<c>trustProxy</c>).</summary>
public sealed class TrustProxyOptions
{
    private TrustProxyOptions()
    {
    }

    /// <summary>The number of trusted proxy hops, 1 to 16, or null when a list is given.</summary>
    public int? Hops { get; private init; }

    /// <summary>The trusted proxy addresses, or null when a hop count is given.</summary>
    public IReadOnlyList<string>? Addresses { get; private init; }

    /// <summary>Trusts a number of proxy hops.</summary>
    public static TrustProxyOptions FromHops(int hops) => new() { Hops = hops };

    /// <summary>Trusts a list of proxy addresses.</summary>
    public static TrustProxyOptions FromAddresses(IReadOnlyList<string> addresses) => new() { Addresses = addresses };
}

/// <summary>Turns the browser beacon on (<c>collector</c>). Not setting it leaves the collector off.</summary>
public sealed class CollectorOptions
{
    /// <summary>The known route templates. An empty list accepts no route.</summary>
    public IReadOnlyList<string>? Routes { get; set; }

    /// <summary>A rule the host provides, as an alternative to <see cref="Routes"/>.</summary>
    public Func<string, bool>? RoutesRule { get; set; }

    /// <summary>Origins allowed besides the same origin (CORS).</summary>
    public IReadOnlyList<string>? Origins { get; set; }

    /// <summary>The largest body in bytes; the default is 1024.</summary>
    public int? BodyLimit { get; set; }

    /// <summary>Requests per client address and minute; the default is 60.</summary>
    public int? RateLimit { get; set; }

    /// <summary>Requests per address and minute when a rate-limit key is used; the default is ten times <see cref="RateLimit"/>.</summary>
    public int? RateLimitPerAddress { get; set; }

    /// <summary>
    /// A key the rate limit counts by instead of the client address alone, such as a
    /// session id; it gets the framework's request or the <see cref="HttpRequest"/>. An
    /// empty or null key, one over 256 characters, or an exception means no key: the address
    /// alone limits. With a key the address only bounds one abusive client, at <see cref="RateLimitPerAddress"/>.
    /// </summary>
    public Func<object?, ValueTask<string?>>? RateLimitKey { get; set; }
}

/// <summary>How the dashboard looks (<c>dashboard</c>).</summary>
public sealed class DashboardOptions
{
    /// <summary>The title; at most 200 characters.</summary>
    public string? Title { get; set; }

    /// <summary>The language; the default is English.</summary>
    public Locale? Locale { get; set; }

    /// <summary>Maps <c>--zw-*</c> custom properties to CSS values.</summary>
    public IReadOnlyDictionary<string, string>? Theme { get; set; }
}

/// <summary>A condition worth the host's attention, passed to <see cref="ZaehlwerkOptions.OnWarning"/>.</summary>
/// <param name="Code">A stable word such as <c>forwarded_for_ignored</c>, <c>day_close_overdue</c> or <c>job_failed</c>.</param>
/// <param name="Message">What happened and what to do.</param>
public sealed record ZaehlwerkWarning(string Code, string Message)
{
    /// <summary>For <c>day_close_overdue</c>: the last closed day, or null if none.</summary>
    public string? LastDayClose { get; init; }

    /// <summary>For <c>job_failed</c>: what was thrown.</summary>
    public Exception? Error { get; init; }
}

/// <summary>
/// What a host passes to configure Zählwerk, as far as it is ported: the
/// settings that validation, the compliance description and ingestion need.
/// A property left <c>null</c> is "not set" and takes the spec's default.
/// </summary>
public sealed class ZaehlwerkOptions
{
    /// <summary>A built-in profile id or an earlier name (<c>profile</c>). Give this or <see cref="CustomProfile"/>.</summary>
    public string? Profile { get; set; }

    /// <summary>A profile the host defines (<c>profile</c>).</summary>
    public CustomProfile? CustomProfile { get; set; }

    /// <summary>The application's name, 1 to 64 characters; the default is <c>default</c> (<c>app</c>).</summary>
    public string? App { get; set; }

    /// <summary>The host's database (<c>database</c>). <see cref="ZaehlwerkService"/> needs it; the compliance description does not read it.</summary>
    public DatabaseOptions? Database { get; set; }

    /// <summary>Receives warnings; one that throws is ignored (<c>onWarning</c>).</summary>
    public Action<ZaehlwerkWarning>? OnWarning { get; set; }

    /// <summary>The prefix of the table names, <c>[a-z0-9_]{1,16}</c>; the default is <c>zw_</c> (<c>tablePrefix</c>).</summary>
    public string? TablePrefix { get; set; }

    /// <summary>The path the dashboard and API are mounted at; the default is <c>/zw</c> (<c>basePath</c>).</summary>
    public string? BasePath { get; set; }

    /// <summary>The longest period one question covers, in days; the default is 366 (<c>maxPeriodDays</c>).</summary>
    public int? MaxPeriodDays { get; set; }

    /// <summary>The minimum group size; the profile's default if not set (<c>k</c>).</summary>
    public int? K { get; set; }

    /// <summary>Retention overrides (<c>retention</c>).</summary>
    public RetentionOptions? Retention { get; set; }

    /// <summary>Allowed property keys per event name (<c>props</c>).</summary>
    public IReadOnlyDictionary<string, IReadOnlyList<string>>? Props { get; set; }

    /// <summary>Known event names (<c>events</c>).</summary>
    public IReadOnlyList<string>? Events { get; set; }

    /// <summary>Event names no person causes (<c>eventsWithoutPerson</c>).</summary>
    public IReadOnlyList<string>? EventsWithoutPerson { get; set; }

    /// <summary>The module depth (<c>modules</c>).</summary>
    public ModulesOptions? Modules { get; set; }

    /// <summary>Route exclusions (<c>routes</c>).</summary>
    public RoutesOptions? Routes { get; set; }

    /// <summary>Which server requests are page views; the default is HTML (<c>views</c>). Give this or <see cref="ViewsRule"/>.</summary>
    public ViewsMode? Views { get; set; }

    /// <summary>A rule the host provides for which requests are page views (<c>views</c>).</summary>
    public Func<RecordInput, bool>? ViewsRule { get; set; }

    /// <summary>What happens to bot requests (<c>bots</c>).</summary>
    public BotsMode? Bots { get; set; }

    /// <summary>
    /// Says whether a request may use the HTTP API: it is asked for <see cref="ZaehlwerkAction.View"/>
    /// before <c>meta</c> and <c>stats</c> are answered, and for <see cref="ZaehlwerkAction.Audit"/>
    /// or <see cref="ZaehlwerkAction.Admin"/> before the access log is. Only <c>true</c> allows;
    /// without it every request is refused (<c>authorize</c>). The collector and the dashboard's files
    /// are public. It gets the framework's request or the <see cref="HttpRequest"/> and may be asynchronous;
    /// an exception or a faulted task is a 500 with no data.
    /// </summary>
    public Func<object?, ZaehlwerkAction, ValueTask<bool>>? Authorize { get; set; }

    /// <summary>Returns the user id behind a request (<c>identify</c>).</summary>
    public Func<object?, string?>? Identify { get; set; }

    /// <summary>Looks up a country code from an IP address (<c>country</c>).</summary>
    public Func<string, string?>? Country { get; set; }

    /// <summary>The proxies trusted for the client address; null trusts none (<c>trustProxy</c>).</summary>
    public TrustProxyOptions? TrustProxy { get; set; }

    /// <summary>Turns the browser beacon on; null leaves it off (<c>collector</c>).</summary>
    public CollectorOptions? Collector { get; set; }

    /// <summary>Who runs deletion and day close; the default is auto (<c>jobs</c>). Give this or <see cref="JobsDriver"/>.
    /// Warning: the jobs run in the background on the connection in <see cref="Database"/>, through the same
    /// semaphore as recording. A host must not use that connection outside Zählwerk while jobs run
    /// (it fails with "command already in progress"); give Zählwerk a connection of its own.</summary>
    public JobsMode? Jobs { get; set; }

    /// <summary>A job system the host provides (<c>jobs</c>).</summary>
    public IJobsDriver? JobsDriver { get; set; }

    /// <summary>Whether the access log is on; the profile's default if not set (<c>accessLog</c>).</summary>
    public bool? AccessLog { get; set; }

    /// <summary>
    /// Called for every question and every read of the access log, refusals
    /// included, after it is written to the log (when the log is on) and before
    /// it is answered (<c>onAccess</c>). An exception
    /// stops the question: <see cref="ZaehlwerkService.AskAsync"/> throws it and
    /// answers nothing.
    /// </summary>
    public Func<AccessEntry, Task>? OnAccess { get; set; }

    /// <summary>The host's clock in integer ms UTC, for demo and test instances (<c>now</c>).</summary>
    public Func<long>? Now { get; set; }

    /// <summary>How the dashboard looks (<c>dashboard</c>).</summary>
    public DashboardOptions? Dashboard { get; set; }
}
