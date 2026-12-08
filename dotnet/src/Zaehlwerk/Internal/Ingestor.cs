using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Zaehlwerk.Internal;

/// <summary>
/// Turns one view or event into the row to store. The returned row carries
/// no IP address, user agent, user id or raw path.
/// </summary>
internal static partial class Ingestor
{
    private const int MaxPropString = 64;
    private const long HourMs = 3_600_000;
    private const long DayMs = 86_400_000;
    private const long MaxSafeInteger = 9_007_199_254_740_991;

    public static async Task<EventRow?> RunAsync(IngestInput input, IngestContext ctx, CancellationToken ct = default)
    {
        var profile = ctx.Profile;
        if (input.At is > MaxSafeInteger or < -MaxSafeInteger)
        {
            throw new ArgumentOutOfRangeException(nameof(input), "ingest: at must be an integer millisecond timestamp");
        }
        var userId = NonEmpty(input.UserId);
        var ip = NonEmpty(input.Ip);
        var userAgent = input.UserAgent ?? string.Empty;

        string name;
        string? props = null;
        if (input.IsView)
        {
            if (string.IsNullOrEmpty(input.Route))
            {
                return null;
            }
            name = input.Route;
        }
        else
        {
            if (string.IsNullOrEmpty(input.Name))
            {
                throw new ArgumentException("ingest: event name must be a non-empty string", nameof(input));
            }
            name = input.Name;
            ctx.Props.TryGetValue(name, out var allowed);
            props = FilterProps(input.Props, allowed);
        }

        var visitor = await VisitorHash.ComputeAsync(profile.Visitor.Identity, userId, ip, userAgent, ctx.App, input.At, ctx.Salts, ct).ConfigureAwait(false);

        string? country = null;
        if (profile.Country.Allowed && ctx.Country is not null && ip is not null)
        {
            country = NormalizeCountry(ctx.Country(ip));
        }

        return new EventRow(
            TruncateTs(input.At, profile.TimeResolution),
            ctx.App,
            input.IsView ? "view" : "event",
            name,
            props,
            visitor,
            profile.ReferrerHost && input.IsView ? ReferrerHost(input.Referrer) : null,
            country,
            ClassifyDevice(userAgent) switch
            {
                Device.Mobile => "mobile",
                Device.Tablet => "tablet",
                _ => "desktop",
            });
    }

    private static string? NonEmpty(string? v) => string.IsNullOrEmpty(v) ? null : v;

    /// <summary>Floors a millisecond timestamp to the start of its UTC hour or day.</summary>
    public static long TruncateTs(long at, TimeResolution resolution)
    {
        var unit = resolution == TimeResolution.Hour ? HourMs : DayMs;
        var q = Math.DivRem(at, unit, out var rem);
        return (rem < 0 ? q - 1 : q) * unit;
    }

    /// <summary>The UTC day (<c>YYYY-MM-DD</c>) of a millisecond timestamp.</summary>
    public static string UtcDay(long at)
    {
        try
        {
            return DateTimeOffset.FromUnixTimeMilliseconds(at).UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        }
        catch (ArgumentOutOfRangeException)
        {
            throw new ArgumentOutOfRangeException(nameof(at), "ingest: at is outside the supported range of dates");
        }
    }

    /// <summary>
    /// Keeps only allow-listed keys with string (at most 64 UTF-16 units),
    /// finite number or boolean values, as JSON text with the keys in the
    /// order JavaScript lists them. Null when nothing is left. The key
    /// <c>__proto__</c> is dropped, as assigning to it on a JavaScript
    /// object does nothing.
    /// </summary>
    public static string? FilterProps(IReadOnlyDictionary<string, object?>? props, IReadOnlyList<string>? allowed)
    {
        if (props is null || allowed is null)
        {
            return null;
        }
        var kept = new JObject();
        foreach (var key in allowed)
        {
            if (key == "__proto__" || !props.TryGetValue(key, out var value))
            {
                continue;
            }
            switch (value)
            {
                case string s when s.Length <= MaxPropString:
                    kept[key] = s;
                    break;
                case bool b:
                    kept[key] = b;
                    break;
                default:
                    if (AsFiniteNumber(value) is { } d)
                    {
                        kept[key] = d;
                    }
                    break;
            }
        }
        return kept.Keys.Count > 0 ? Js.Stringify(kept) : null;
    }

    private static double? AsFiniteNumber(object? value)
    {
        double d;
        switch (value)
        {
            case double x: d = x; break;
            case float x: d = x; break;
            case int x: d = x; break;
            case long x: d = x; break;
            case short x: d = x; break;
            case sbyte x: d = x; break;
            case byte x: d = x; break;
            case ushort x: d = x; break;
            case uint x: d = x; break;
            case ulong x: d = x; break;
            case decimal x: d = (double)x; break;
            default: return null;
        }
        return double.IsFinite(d) ? d : null;
    }

    /// <summary>Coarse device class from the user agent; no browser versions kept.</summary>
    public static Device ClassifyDevice(string? userAgent)
    {
        var ua = AsciiLower(userAgent ?? string.Empty);
        if (TabletRegex().IsMatch(ua))
        {
            return Device.Tablet;
        }
        if (ua.Contains("windows phone", StringComparison.Ordinal))
        {
            return Device.Mobile;
        }
        if (ua.Contains("android", StringComparison.Ordinal))
        {
            return ua.Contains("mobile", StringComparison.Ordinal) ? Device.Mobile : Device.Tablet;
        }
        return MobileRegex().IsMatch(ua) ? Device.Mobile : Device.Desktop;
    }

    /// <summary>Lowercases A-Z only, which is all a JavaScript <c>/i</c> match of an ASCII pattern folds.</summary>
    public static string AsciiLower(string s)
    {
        return string.Create(s.Length, s, static (span, src) =>
        {
            for (var i = 0; i < span.Length; i++)
            {
                var c = src[i];
                span[i] = c is >= 'A' and <= 'Z' ? (char)(c + 32) : c;
            }
        });
    }

    [GeneratedRegex("ipad|tablet|kindle|silk", RegexOptions.ECMAScript)]
    private static partial Regex TabletRegex();

    [GeneratedRegex("mobi|iphone|ipod", RegexOptions.ECMAScript)]
    private static partial Regex MobileRegex();

    /// <summary>Lowercase host of a referrer URL as <c>new URL(referrer).hostname</c> gives it; no port, path or query. Null if it does not parse or has no host.</summary>
    public static string? ReferrerHost(string? referrer) =>
        string.IsNullOrEmpty(referrer) ? null : UrlHost.Parse(referrer);

    /// <summary>
    /// The upper-case two-letter code, or null. Upper-casing is JavaScript's,
    /// which turns a few single characters into two letters (for example the
    /// sharp s into SS).
    /// </summary>
    public static string? NormalizeCountry(string? code)
    {
        if (code is null)
        {
            return null;
        }
        var sb = new StringBuilder(code.Length);
        foreach (var c in code)
        {
            switch (c)
            {
                case 'ß': sb.Append("SS"); break;
                case 'ﬀ': sb.Append("FF"); break;
                case 'ﬁ': sb.Append("FI"); break;
                case 'ﬂ': sb.Append("FL"); break;
                case 'ﬅ':
                case 'ﬆ': sb.Append("ST"); break;
                case 'ı': sb.Append('I'); break;
                case 'ſ': sb.Append('S'); break;
                case >= 'a' and <= 'z': sb.Append((char)(c - 32)); break;
                default: sb.Append(c); break;
            }
        }
        var upper = sb.ToString();
        return upper.Length == 2 && upper.All(static c => c is >= 'A' and <= 'Z') ? upper : null;
    }
}

/// <summary>The daily visitor hash (spec "Visitor hash").</summary>
internal static class VisitorHash
{
    /// <summary>
    /// <c>sha256(salt || app || 0x00 || identity)[0..16]</c> as 32 lower-case hex
    /// characters, the identity being <c>u:&lt;user id&gt;</c> or
    /// <c>a:&lt;ip&gt; 0x00 &lt;user agent&gt;</c>. Null when no allowed identity source
    /// is available; throws <see cref="DayClosedException"/> when the day is closed.
    /// </summary>
    public static async Task<string?> ComputeAsync(
        IReadOnlyList<IdentitySource> order,
        string? userId,
        string? ip,
        string? userAgent,
        string app,
        long at,
        ISaltSource salts,
        CancellationToken ct = default)
    {
        var identity = IdentityBytes(order, userId, ip, userAgent);
        if (identity is null)
        {
            return null;
        }
        var day = Ingestor.UtcDay(at);
        var salt = await salts.SaltForAsync(day, ct).ConfigureAwait(false) ?? throw new DayClosedException(day);
        if (salt.Length != 32)
        {
            throw new InvalidOperationException("ingest: salt must be exactly 32 bytes");
        }
        return Hash(salt, app, identity);
    }

    /// <summary>The hash of a salt, an app and identity bytes.</summary>
    public static string Hash(byte[] salt, string app, byte[] identity)
    {
        using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        sha.AppendData(salt);
        sha.AppendData(Encoding.UTF8.GetBytes(app));
        sha.AppendData([0]);
        sha.AppendData(identity);
        return Convert.ToHexStringLower(sha.GetHashAndReset().AsSpan(0, 16));
    }

    private static byte[]? IdentityBytes(IReadOnlyList<IdentitySource> order, string? userId, string? ip, string? userAgent)
    {
        foreach (var source in order)
        {
            if (source == IdentitySource.UserId && userId is not null)
            {
                return Encoding.UTF8.GetBytes($"u:{userId}");
            }
            if (source == IdentitySource.IpUa && ip is not null)
            {
                return Encoding.UTF8.GetBytes($"a:{ip}\u0000{userAgent ?? string.Empty}");
            }
        }
        return null;
    }
}

/// <summary>Process-local salts: a random 32-byte salt per UTC day, kept in memory.</summary>
internal sealed class MemorySaltSource : ISaltSource
{
    private readonly Dictionary<string, byte[]> _salts = new(StringComparer.Ordinal);

    public Task<byte[]?> SaltForAsync(string day, CancellationToken ct = default)
    {
        lock (_salts)
        {
            if (!_salts.TryGetValue(day, out var salt))
            {
                salt = RandomNumberGenerator.GetBytes(32);
                _salts[day] = salt;
            }
            return Task.FromResult<byte[]?>(salt);
        }
    }
}
