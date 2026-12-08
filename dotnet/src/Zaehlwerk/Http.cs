using System.Text;
using Zaehlwerk.Internal.Http;

namespace Zaehlwerk;

/// <summary>What <see cref="ZaehlwerkOptions.Authorize"/> is asked to allow.</summary>
public enum ZaehlwerkAction
{
    /// <summary>Reading the dashboard's data: <c>meta</c> and <c>stats</c>.</summary>
    View,

    /// <summary>Reading the access log (also allowed by <see cref="Audit"/>); shown as a right in <c>meta</c>.</summary>
    Admin,

    /// <summary>Reading the access log.</summary>
    Audit,
}

/// <summary>
/// A request as the HTTP handler sees it, with no framework behind it. An
/// adapter fills it from the server's request. It is what
/// <see cref="ZaehlwerkOptions.Authorize"/>, <see cref="ZaehlwerkOptions.Identify"/>
/// and <see cref="CollectorOptions.RateLimitKey"/> receive when the adapter
/// gives no request object of its own (<see cref="HandlerContext.Request"/>).
/// </summary>
public sealed record HttpRequest
{
    /// <summary>The method; the six standard ones in any case, anything else as given.</summary>
    public required string Method { get; init; }

    /// <summary>
    /// The path as sent, percent-encoded and without the query, including
    /// <see cref="ZaehlwerkOptions.BasePath"/>. The handler matches it as it is:
    /// <c>//</c>, a trailing slash, <c>..</c> and <c>%2F</c> are not the path of any file.
    /// </summary>
    public required string Path { get; init; }

    /// <summary>The query string, without the <c>?</c>.</summary>
    public string? Query { get; init; }

    /// <summary>
    /// The header lines as name and value pairs, names in any case. A header sent
    /// on several lines is passed once per line and read as all of them joined with ", ".
    /// </summary>
    public IEnumerable<KeyValuePair<string, string>>? Headers { get; init; }

    /// <summary>
    /// The body, which the collector reads: at most its body limit and one byte
    /// more, never the rest. Null is an empty body.
    /// </summary>
    public Stream? Body { get; init; }

    /// <summary>
    /// A header by name, whatever the case: its lines joined with ", ", each without
    /// the leading and trailing space, tab and line breaks the web <c>Headers</c> class drops.
    /// </summary>
    public string? Header(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        List<string>? lines = null;
        foreach (var (key, value) in Headers ?? [])
        {
            if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
            {
                (lines ??= []).Add(HttpText.TrimHeader(value));
            }
        }
        return lines is null ? null : string.Join(", ", lines);
    }
}

/// <summary>What an adapter hands the handler besides the request.</summary>
public sealed record HandlerContext
{
    /// <summary>The framework's own request; <c>Authorize</c>, <c>Identify</c> and <c>RateLimitKey</c> get it. Without it they get the <see cref="HttpRequest"/>.</summary>
    public object? Request { get; init; }

    /// <summary>The actor for the access log; by default what <c>Identify</c> returns, else <c>anonymous</c>.</summary>
    public string? Actor { get; init; }

    /// <summary>The connection's address; the collector needs it (with <c>TrustProxy</c>).</summary>
    public string? RemoteAddress { get; init; }
}

/// <summary>An answer of the HTTP handler.</summary>
/// <param name="Status">The status code.</param>
/// <param name="Headers">The headers in the order set, names in lower case. No name or value holds a line break.</param>
/// <param name="Body">The body; empty for a status without one.</param>
public sealed record HttpResponse(int Status, IReadOnlyList<KeyValuePair<string, string>> Headers, byte[] Body)
{
    /// <summary>A header by name in any case, or null.</summary>
    public string? Header(string name) =>
        Headers.Where(h => string.Equals(h.Key, name, StringComparison.OrdinalIgnoreCase)).Select(h => h.Value).FirstOrDefault();

    /// <summary>The body as UTF-8 text.</summary>
    public string Text => Encoding.UTF8.GetString(Body);
}
