using System.Text;
using System.Text.RegularExpressions;

namespace Zaehlwerk.Internal.Http;

/// <summary>Why a beacon was dropped before storage; its content is never kept.</summary>
internal static class CollectRejection
{
    public const string Malformed = "malformed";
    public const string InvalidRoute = "invalid_route";
    public const string UnknownRoute = "unknown_route";
}

/// <summary>Fixed one-minute windows per client address or key, in memory and per process. Keys are held only until their window ends and never stored.</summary>
internal sealed class RateLimiter(int limit, int maxKeys = RateLimiter.DefaultMaxKeys)
{
    public const int DefaultMaxKeys = 10_000;
    private const long WindowMs = 60_000;

    private sealed class Window(string key, long start)
    {
        public string Key { get; } = key;

        public long Start { get; } = start;

        public int Count { get; set; } = 1;
    }

    private readonly object _lock = new();

    // The list is in start order: a window moves to the end when it restarts.
    private readonly LinkedList<Window> _order = new();
    private readonly Dictionary<string, LinkedListNode<Window>> _windows = new(StringComparer.Ordinal);

    /// <summary>Counts one request; returns the seconds to wait when over the limit.</summary>
    public int? Take(string key, long now)
    {
        lock (_lock)
        {
            // Drop expired windows from the front; stops at the first live one.
            while (_order.First is { } first && now - first.Value.Start >= WindowMs)
            {
                _order.RemoveFirst();
                _windows.Remove(first.Value.Key);
            }
            if (!_windows.TryGetValue(key, out var node))
            {
                // Bounded memory: under a flood of new addresses the oldest window
                // gives way (its address may then send again early).
                if (_windows.Count >= maxKeys && _order.First is { } oldest)
                {
                    _order.RemoveFirst();
                    _windows.Remove(oldest.Value.Key);
                }
                _windows[key] = _order.AddLast(new Window(key, now));
                return null;
            }
            node.Value.Count++;
            if (node.Value.Count <= limit)
            {
                return null;
            }
            var wait = (node.Value.Start + WindowMs - now + 999) / 1000;
            return (int)Math.Max(1, wait);
        }
    }
}

/// <summary>What the collector needs from the core.</summary>
internal sealed record CollectorDeps(
    CollectorOptions Config,
    bool TrustProxy,
    Func<string, string?, HttpRequest, HandlerContext, CancellationToken, Task> Record,
    Func<string, CancellationToken, Task> Reject,
    Func<HttpRequest, HandlerContext, string> Client,
    Action<Exception> Fail,
    Func<long> Now);

/// <summary><c>POST &lt;basePath&gt;/collect</c> (spec "Collector"); public, not behind <c>Authorize</c>.</summary>
internal sealed partial class Collector
{
    /// <summary>Default largest beacon body in bytes.</summary>
    public const int BodyLimitDefault = 1024;

    /// <summary>Default beacons per client address and minute, per process.</summary>
    public const int RateLimitDefault = 60;

    /// <summary>Longest rate-limit key that counts; a longer one is treated as no key.</summary>
    private const int MaxHostKey = 256;

    private const int MaxRoute = 200;
    private const int MaxSegments = 16;

    private static readonly UTF8Encoding Lenient = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: false);

    private readonly CollectorDeps _deps;
    private readonly IReadOnlyList<string> _origins;
    private readonly int _bodyLimit;
    private readonly RateLimiter _keyLimiter;
    private readonly RateLimiter _addressLimiter;
    private readonly RateLimiter _ceilingLimiter;

    public Collector(CollectorDeps deps)
    {
        _deps = deps;
        var config = deps.Config;
        _origins = config.Origins ?? [];
        _bodyLimit = config.BodyLimit ?? BodyLimitDefault;
        var perKey = config.RateLimit ?? RateLimitDefault;
        _keyLimiter = new RateLimiter(perKey);
        _addressLimiter = new RateLimiter(perKey);
        // With a host key the address only bounds one abusive client, whose key
        // can rotate: a higher ceiling (spec "Collector").
        _ceilingLimiter = new RateLimiter(config.RateLimitPerAddress ?? perKey * 10);
    }

    // ---- the route template rule ------------------------------------------------

    [GeneratedRegex(@"^:[A-Za-z_][A-Za-z0-9_]*\z", RegexOptions.ECMAScript)]
    private static partial Regex Param();

    [GeneratedRegex(@"^[A-Za-z0-9._~!$&'()*+,;=:-]+\z", RegexOptions.ECMAScript)]
    private static partial Regex Literal();

    [GeneratedRegex(@"^\d+\z", RegexOptions.ECMAScript)]
    private static partial Regex Digits();

    [GeneratedRegex(@"^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\z", RegexOptions.ECMAScript | RegexOptions.IgnoreCase)]
    private static partial Regex Uuid();

    [GeneratedRegex(@"^[0-9a-f]{16,}\z", RegexOptions.ECMAScript | RegexOptions.IgnoreCase)]
    private static partial Regex LongHex();

    /// <summary>
    /// Whether <paramref name="route"/> looks like a route template (spec "Collector"): starts
    /// with <c>/</c>, at most 200 characters and 16 segments, parameters only as <c>:name</c>,
    /// no query, fragment, <c>@</c> or <c>%</c>, and no segment that looks like a value (only
    /// digits, a UUID, 16 or more hex digits). <c>*</c> is allowed only as the last segment.
    /// </summary>
    public static bool IsRouteTemplate(string route)
    {
        if (route.Length > MaxRoute || !route.StartsWith('/'))
        {
            return false;
        }
        if (route.Any(c => c is '?' or '#' or '@' or '%' || Js.IsSpace(c)))
        {
            return false;
        }
        if (route == "/")
        {
            return true;
        }
        var segments = route[1..].Split('/');
        if (segments.Length > MaxSegments)
        {
            return false;
        }
        var last = segments.Length - 1;
        for (var i = 0; i < segments.Length; i++)
        {
            var s = segments[i];
            if (s.Length == 0)
            {
                // Only a trailing slash.
                if (!(i == last && i > 0))
                {
                    return false;
                }
            }
            else if (s == "*")
            {
                if (i != last)
                {
                    return false;
                }
            }
            else if (s[0] == ':')
            {
                if (!Param().IsMatch(s))
                {
                    return false;
                }
            }
            else if (!Literal().IsMatch(s) || Digits().IsMatch(s) || Uuid().IsMatch(s) || LongHex().IsMatch(s))
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>Whether the allow-list accepts <paramref name="route"/>; a rule that throws rejects.</summary>
    public static bool IsAllowedRoute(string route, CollectorOptions config)
    {
        if (config.RoutesRule is { } rule)
        {
            try
            {
                return rule(route);
            }
            catch (Exception)
            {
                return false;
            }
        }
        return config.Routes is null || config.Routes.Contains(route, StringComparer.Ordinal);
    }

    /// <summary>The beacon body <c>{ route, referrer? }</c>, or the reason it is dropped.</summary>
    public static (string? Rejection, string Route, string? Referrer) ParseBeacon(string text)
    {
        object? body;
        try
        {
            body = JsonTree.Parse(text);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return (CollectRejection.Malformed, string.Empty, null);
        }
        if (body is not JObject b)
        {
            return (CollectRejection.Malformed, string.Empty, null);
        }
        if (b.Keys.Any(k => k is not ("route" or "referrer")))
        {
            return (CollectRejection.Malformed, string.Empty, null);
        }
        if (b["route"] is not string route)
        {
            return (CollectRejection.Malformed, string.Empty, null);
        }
        return b["referrer"] switch
        {
            null => (null, route, null),
            string referrer => (null, route, referrer),
            _ => (CollectRejection.Malformed, string.Empty, null),
        };
    }

    // ---- the body ----------------------------------------------------------------

    /// <summary>
    /// Reads at most <paramref name="limit"/> bytes of the body as UTF-8 (a BOM is dropped,
    /// bytes that are not UTF-8 become U+FFFD); null when it is longer. It stops reading one byte
    /// past the limit, so a body of any size costs at most the limit in memory.
    /// </summary>
    public static async Task<string?> ReadLimitedAsync(Stream? body, string? contentLength, int limit, CancellationToken ct)
    {
        if (contentLength is not null && Js.ToNumber(contentLength) > limit)
        {
            return null;
        }
        if (body is null)
        {
            return string.Empty;
        }
        var buffer = new byte[Math.Min(limit, 8192) + 1];
        using var all = new MemoryStream();
        while (true)
        {
            var want = (int)Math.Min(buffer.Length, (long)limit + 1 - all.Length);
            var n = await body.ReadAsync(buffer.AsMemory(0, want), ct).ConfigureAwait(false);
            if (n == 0)
            {
                break;
            }
            all.Write(buffer, 0, n);
            if (all.Length > limit)
            {
                return null;
            }
        }
        var bytes = all.ToArray().AsSpan();
        if (bytes.StartsWith("﻿"u8))
        {
            bytes = bytes[3..];
        }
        return Lenient.GetString(bytes);
    }

    // ---- the origin ----------------------------------------------------------------

    /// <summary>
    /// Whether a browser request comes from the page's own origin, or from one on the
    /// allow-list (returned so the response can name it). <c>Sec-Fetch-Site: same-origin</c>
    /// is the browser's own verdict and wins. Without it, <c>Origin</c> is compared by host
    /// with <paramref name="hosts"/> (the <c>Host</c> header and, behind a trusted proxy,
    /// <c>X-Forwarded-Host</c>), so a TLS-terminating proxy does not make the page look foreign.
    /// Requests without <c>Origin</c> and <c>Sec-Fetch-Site</c> (not from a browser) pass:
    /// they can forge either header anyway.
    /// </summary>
    public static (bool Ok, string? Cors) OriginOf(string? origin, string? site, IReadOnlyList<string> origins, IReadOnlyList<string> hosts)
    {
        if (site == "same-origin")
        {
            return (true, null);
        }
        if (origin is not null && origin != "null")
        {
            if (origins.Contains(origin, StringComparer.Ordinal))
            {
                return (true, origin);
            }
            if (site is not null && site != "none")
            {
                return (false, null);
            }
            var host = UrlHost.HostWithPort(origin);
            return host is not null && hosts.Contains(host, StringComparer.Ordinal) ? (true, null) : (false, null);
        }
        return site is null or "none" ? (true, null) : (false, null);
    }

    /// <summary>
    /// The hosts a same-origin page may have, as <see cref="OriginOf"/> compares them: the
    /// <c>Host</c> header and, behind a trusted proxy, each <c>X-Forwarded-Host</c> entry, read
    /// like the host of a URL (lower case, the default port of the scheme dropped). The scheme
    /// is the origin's, so the host is read for both http and https.
    /// </summary>
    public static List<string> OwnHosts(string? host, string? forwardedHost, bool trustProxy)
    {
        var names = new List<string>();
        if (host is not null)
        {
            names.Add(host);
        }
        if (trustProxy && forwardedHost is not null)
        {
            names.AddRange(forwardedHost.Split(','));
        }
        var hosts = new List<string>();
        foreach (var name in names)
        {
            var h = Js.TrimJs(name);
            if (h.Length == 0 || h.Any(c => c is '/' or '\\' or '?' or '#' or '@'))
            {
                // Not a host: a URL would read something else out of it.
                continue;
            }
            foreach (var scheme in new[] { "http", "https" })
            {
                if (UrlHost.HostWithPort($"{scheme}://{h}") is { Length: > 0 } parsed && !hosts.Contains(parsed, StringComparer.Ordinal))
                {
                    hosts.Add(parsed);
                }
            }
        }
        return hosts;
    }

    // ---- the request ---------------------------------------------------------------

    private static readonly KeyValuePair<string, string>[] NoHeaders = [];

    private static bool IsAllowedType(string contentType)
    {
        var lower = Ingestor.AsciiLower(contentType);
        foreach (var prefix in new[] { "text/plain", "application/json" })
        {
            if (!lower.StartsWith(prefix, StringComparison.Ordinal))
            {
                continue;
            }
            var i = prefix.Length;
            while (i < lower.Length && Js.IsSpace(lower[i]))
            {
                i++;
            }
            return i == lower.Length || lower[i] == ';';
        }
        return false;
    }

    private static List<KeyValuePair<string, string>> One(string name, string value) => [new(name, value)];

    /// <summary>Answers a collector request. <paramref name="headers"/> holds one merged value per lower-case name.</summary>
    public async Task<HttpResponse> HandleAsync(HttpRequest request, IReadOnlyDictionary<string, string> headers, HandlerContext ctx, CancellationToken ct)
    {
        string? H(string name) => headers.GetValueOrDefault(name);
        var from = OriginOf(H("origin"), H("sec-fetch-site"), _origins, OwnHosts(H("host"), H("x-forwarded-host"), _deps.TrustProxy));
        IEnumerable<KeyValuePair<string, string>> cors =
            from.Ok && from.Cors is not null
                ? [new("access-control-allow-origin", from.Cors), new("vary", "origin")]
                : _origins.Count > 0 ? One("vary", "origin") : NoHeaders;
        var method = HttpText.NormalizeMethod(request.Method);
        if (method == "OPTIONS")
        {
            if (!from.Ok || from.Cors is null)
            {
                return Json.Reply(403, new JObject { ["error"] = "forbidden_origin" });
            }
            return Json.Reply(
                204,
                null,
                Json.Merge(
                    cors,
                    [
                        new("access-control-allow-methods", "POST"),
                        new("access-control-allow-headers", "content-type"),
                        new("access-control-max-age", "86400"),
                    ]));
        }
        if (method != "POST")
        {
            return Json.Reply(405, new JObject { ["error"] = "method_not_allowed" }, One("allow", _origins.Count > 0 ? "POST, OPTIONS" : "POST"));
        }
        if (!from.Ok)
        {
            return Json.Reply(403, new JObject { ["error"] = "forbidden_origin" });
        }
        string? hostKey = null;
        if (_deps.Config.RateLimitKey is { } keyOf)
        {
            try
            {
                hostKey = await keyOf(ctx.Request ?? request).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // A failing callback means the address alone limits; never the key.
                hostKey = null;
            }
        }
        var address = _deps.Client(request, ctx);
        var now = _deps.Now();
        // With a key, the key bucket decides first: a refused request is not
        // counted in the address ceiling, so one noisy key cannot drain it.
        var wait = !string.IsNullOrEmpty(hostKey) && hostKey.Length <= MaxHostKey
            ? _keyLimiter.Take(hostKey, now) ?? _ceilingLimiter.Take(address, now)
            : _addressLimiter.Take(address, now);
        if (wait is { } seconds)
        {
            return Json.Reply(429, new JObject { ["error"] = "rate_limited" }, Json.Merge(cors, One("retry-after", seconds.ToString(System.Globalization.CultureInfo.InvariantCulture))));
        }
        if (!IsAllowedType(H("content-type") ?? string.Empty))
        {
            return Json.Reply(415, new JObject { ["error"] = "unsupported_media_type" }, cors);
        }
        var text = await ReadLimitedAsync(request.Body, H("content-length"), _bodyLimit, ct).ConfigureAwait(false);
        if (text is null)
        {
            return Json.Reply(413, new JObject { ["error"] = "payload_too_large" }, cors);
        }

        var (rejection, route, referrer) = ParseBeacon(text);
        try
        {
            rejection ??= !IsRouteTemplate(route)
                ? CollectRejection.InvalidRoute
                : !IsAllowedRoute(route, _deps.Config) ? CollectRejection.UnknownRoute : null;
            if (rejection is not null)
            {
                // Counted without content: the route is never kept.
                await _deps.Reject(rejection, ct).ConfigureAwait(false);
                return Json.Reply(400, new JObject { ["error"] = "invalid_beacon", ["reason"] = rejection }, cors);
            }
            await _deps.Record(route, referrer, request, ctx, ct).ConfigureAwait(false);
            return Json.Reply(204, null, cors);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            _deps.Fail(e);
            return Json.Reply(500, new JObject { ["error"] = "internal" }, cors);
        }
    }
}
