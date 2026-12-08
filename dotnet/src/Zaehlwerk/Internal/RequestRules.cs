using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace Zaehlwerk.Internal;

/// <summary>The rules that read a request: client address, view, route template, exclusion and bot.</summary>
internal static partial class RequestRules
{
    /// <summary>
    /// Reads one header, whatever the case of its name. A header sent on several
    /// lines is joined with ", " in the order given, as Node joins it, so no
    /// line is skipped.
    /// </summary>
    public static string? Header(IEnumerable<KeyValuePair<string, string>>? headers, string name)
    {
        if (headers is null)
        {
            return null;
        }
        List<string>? lines = null;
        foreach (var (key, value) in headers)
        {
            if (string.Equals(key, name, StringComparison.OrdinalIgnoreCase))
            {
                (lines ??= []).Add(value);
            }
        }
        return lines is null ? null : string.Join(", ", lines);
    }

    private static bool IsIPv4(string s)
    {
        var parts = s.Split('.');
        return parts.Length == 4 && parts.All(p =>
            p.Length is >= 1 and <= 3 &&
            p.All(c => c is >= '0' and <= '9') &&
            (p.Length == 1 || p[0] != '0') &&
            int.Parse(p, System.Globalization.CultureInfo.InvariantCulture) <= 255);
    }

    private static bool IsIp(string s)
    {
        if (IsIPv4(s))
        {
            return true;
        }
        return s.Contains(':', StringComparison.Ordinal) &&
            IPAddress.TryParse(s, out var ip) && ip.AddressFamily == AddressFamily.InterNetworkV6;
    }

    /// <summary>
    /// One address as the hash sees it: lower case, without brackets, port or
    /// IPv4-mapped prefix; empty for anything that is not an IP address.
    /// </summary>
    public static string NormalizeIp(string ip)
    {
        var s = Ingestor.AsciiLower(Js.TrimJs(ip));
        var bracketed = Bracketed().Match(s);
        if (bracketed.Success)
        {
            s = bracketed.Groups[1].Value;
        }
        var v4Port = V4Port().Match(s);
        if (v4Port.Success)
        {
            s = v4Port.Groups[1].Value;
        }
        if (s.StartsWith("::ffff:", StringComparison.Ordinal) && IsIPv4(s[7..]))
        {
            s = s[7..];
        }
        return IsIp(s) ? s : string.Empty;
    }

    [GeneratedRegex(@"^\[([^\]]+)\](?::\d+)?\z", RegexOptions.ECMAScript)]
    private static partial Regex Bracketed();

    [GeneratedRegex(@"^(\d{1,3}(?:\.\d{1,3}){3}):\d+\z", RegexOptions.ECMAScript)]
    private static partial Regex V4Port();

    /// <summary>
    /// The client address. The chain is the <c>X-Forwarded-For</c> addresses
    /// followed by the connection's; with a hop count the client is that many
    /// places from the end, with a list of proxies it is the last address not
    /// in the list. Without trust the header is ignored.
    /// </summary>
    public static string? ClientIp(string? forwardedFor, string? remoteAddress, TrustProxyOptions? trust)
    {
        var normalized = remoteAddress is null ? string.Empty : NormalizeIp(remoteAddress);
        string? remote = normalized.Length == 0 ? null : normalized;
        if (trust is null || forwardedFor is null || remote is null)
        {
            return remote;
        }
        var chain = forwardedFor.Split(',').Select(NormalizeIp).Where(s => s.Length > 0).Append(remote).ToList();
        if (trust.Hops is { } hops)
        {
            // Fewer addresses than hops: the request did not come through the
            // proxies, so the header is the client's own claim.
            return chain.Count - 1 - hops < 0 ? remote : chain[chain.Count - 1 - hops];
        }
        var proxies = new HashSet<string>((trust.Addresses ?? []).Select(NormalizeIp), StringComparer.Ordinal);
        for (var i = chain.Count - 1; i >= 0; i--)
        {
            if (!proxies.Contains(chain[i]))
            {
                return chain[i];
            }
        }
        return chain[0];
    }

    private static bool Prefetch(RecordRequest r)
    {
        var purpose = Ingestor.AsciiLower(Header(r.Headers, "sec-purpose") ?? Header(r.Headers, "purpose") ?? string.Empty);
        return purpose.Contains("prefetch", StringComparison.Ordinal) || Header(r.Headers, "next-router-prefetch") is not null;
    }

    /// <summary>Whether a finished request counts as a page view under the <c>views</c> setting.</summary>
    public static bool IsView(RecordRequest r, string views, Func<RecordInput, bool>? rule)
    {
        if (views == "none")
        {
            return false;
        }
        if (!string.Equals(r.Method, "get", StringComparison.OrdinalIgnoreCase) || Prefetch(r))
        {
            return false;
        }
        if (r.Status is < 200 or > 299)
        {
            return false;
        }
        return views switch
        {
            "all" => true,
            "html" => IsHtml(r.ContentType),
            _ => rule!(new RecordInput(r.Method, r.Route, r.Status, r.ContentType)),
        };
    }

    /// <summary><c>/^\s*text\/html\b/i</c>.</summary>
    private static bool IsHtml(string? contentType)
    {
        if (contentType is null)
        {
            return false;
        }
        var i = 0;
        while (i < contentType.Length && Js.IsBlank(contentType[i].ToString()))
        {
            i++;
        }
        const string Html = "text/html";
        if (contentType.Length - i < Html.Length ||
            Ingestor.AsciiLower(contentType.Substring(i, Html.Length)) != Html)
        {
            return false;
        }
        var end = i + Html.Length;
        return end == contentType.Length || !IsWordChar(contentType[end]);
    }

    private static bool IsWordChar(char c) => c is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z') or (>= '0' and <= '9') or '_';

    // A segment that matches the rest of the path: `*`, `{*splat}`, `:path(*)`, `[...slug]`.
    [GeneratedRegex(@"^(\*\w*|\{\*\w*\}|:\w+(\(\.?\*\)|\*)|\[\[?\.\.\.\w+\]\]?)\z", RegexOptions.ECMAScript)]
    private static partial Regex CatchAll();

    /// <summary>
    /// The template to record: a route that is only a catch-all is null; a
    /// catch-all after a fixed prefix becomes the prefix and <c>*</c>.
    /// </summary>
    public static string? RecordedRoute(string route)
    {
        var last = route.LastIndexOf('/');
        var segment = last < 0 ? route : route[(last + 1)..];
        if (!CatchAll().IsMatch(segment))
        {
            return route;
        }
        var prefix = last < 0 ? string.Empty : route[..last];
        return prefix.Length == 0 ? null : $"{prefix}/*";
    }

    /// <summary><c>routes.exclude</c>: a template, or a prefix ending in <c>*</c>.</summary>
    public static bool IsExcluded(string route, IReadOnlyList<string> exclude) =>
        exclude.Any(p => p.EndsWith('*') ? route.StartsWith(p[..^1], StringComparison.Ordinal) : route == p);

    // Crawlers, link previews, monitors, headless browsers and HTTP libraries.
    [GeneratedRegex(@"\bbot\b|bot/|crawl|spider|slurp|scrape|archiver|facebookexternalhit|embedly|preview|headless|lighthouse|pingdom|uptime|monitor|python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|java/|curl/|wget/|libwww|axios/|node-fetch|undici|postman", RegexOptions.ECMAScript)]
    private static partial Regex Bot();

    /// <summary>Known bots and crawlers, by user agent.</summary>
    public static bool IsBot(string? userAgent) => userAgent is not null && Bot().IsMatch(Ingestor.AsciiLower(userAgent));
}
