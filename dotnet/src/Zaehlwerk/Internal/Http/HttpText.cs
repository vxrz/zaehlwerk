using System.Globalization;
using System.Text;

namespace Zaehlwerk.Internal.Http;

/// <summary>What the handler needs of the web platform: header and query forms, JSON answers, and the day arithmetic JavaScript's <c>Date</c> gives.</summary>
internal static class HttpText
{
    public const long DayMs = 86_400_000;

    private static readonly string[] StandardMethods = ["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"];

    private static readonly int[] MonthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

    private static readonly UTF8Encoding Lenient = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: false);

    /// <summary>A header value without its leading and trailing space, tab, CR and LF, as the web <c>Headers</c> class stores it.</summary>
    public static string TrimHeader(string value) => value.Trim(' ', '\t', '\r', '\n');

    /// <summary>
    /// Header lines to one value per lower-case name: lines of the same name, in any
    /// case, are joined with ", " in the order given.
    /// </summary>
    public static Dictionary<string, string> MergeHeaders(IEnumerable<KeyValuePair<string, string>>? headers)
    {
        var merged = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (name, raw) in headers ?? [])
        {
            var key = Ingestor.AsciiLower(name);
            var value = TrimHeader(raw);
            merged[key] = merged.TryGetValue(key, out var earlier) ? $"{earlier}, {value}" : value;
        }
        return merged;
    }

    /// <summary>The six standard methods in upper case, anything else as given (what <c>new Request</c> does).</summary>
    public static string NormalizeMethod(string method)
    {
        var upper = Ingestor.AsciiLower(method).ToUpperInvariant();
        return StandardMethods.Contains(upper, StringComparer.Ordinal) ? upper : method;
    }

    /// <summary>Whether a header name or value holds a line break.</summary>
    public static bool HasLineBreak(string text) => text.AsSpan().IndexOfAny('\r', '\n') >= 0;

    // ---- query string ----------------------------------------------------

    /// <summary><c>[...new URLSearchParams(query)]</c>: pairs in order, <c>+</c> as space, percent-decoded as UTF-8.</summary>
    public static List<KeyValuePair<string, string>> ParseQuery(string? query)
    {
        var pairs = new List<KeyValuePair<string, string>>();
        foreach (var part in (query ?? string.Empty).Split('&'))
        {
            if (part.Length == 0)
            {
                continue;
            }
            var eq = part.IndexOf('=', StringComparison.Ordinal);
            var name = eq < 0 ? part : part[..eq];
            var value = eq < 0 ? string.Empty : part[(eq + 1)..];
            pairs.Add(new(Decode(name), Decode(value)));
        }
        return pairs;
    }

    private static string Decode(string s)
    {
        var bytes = Encoding.UTF8.GetBytes(s.Replace('+', ' '));
        var output = new List<byte>(bytes.Length);
        for (var i = 0; i < bytes.Length; i++)
        {
            if (bytes[i] == '%' && i + 2 < bytes.Length && IsHex(bytes[i + 1]) && IsHex(bytes[i + 2]))
            {
                output.Add((byte)((Hex(bytes[i + 1]) << 4) | Hex(bytes[i + 2])));
                i += 2;
            }
            else
            {
                output.Add(bytes[i]);
            }
        }
        // A UTF-8 decode that keeps a BOM and replaces what is not UTF-8.
        return Lenient.GetString([.. output]);
    }

    private static bool IsHex(byte b) => b is (>= (byte)'0' and <= (byte)'9') or (>= (byte)'a' and <= (byte)'f') or (>= (byte)'A' and <= (byte)'F');

    private static int Hex(byte b) => b <= (byte)'9' ? b - '0' : (b | 0x20) - 'a' + 10;

    /// <summary>
    /// The query as <c>new URL(...).search</c> gives it, for a header: tab, CR and LF
    /// are dropped, the fragment is cut off, and space, controls, non-ASCII bytes and
    /// <c>" # &lt; &gt; '</c> are percent-encoded. No line break can get through.
    /// </summary>
    public static string SearchOf(string? query)
    {
        var q = (query ?? string.Empty).Replace("\t", string.Empty, StringComparison.Ordinal)
            .Replace("\r", string.Empty, StringComparison.Ordinal)
            .Replace("\n", string.Empty, StringComparison.Ordinal);
        var hash = q.IndexOf('#', StringComparison.Ordinal);
        if (hash >= 0)
        {
            q = q[..hash];
        }
        if (q.Length == 0)
        {
            return string.Empty;
        }
        var sb = new StringBuilder("?");
        foreach (var b in Encoding.UTF8.GetBytes(q))
        {
            if (b <= 0x20 || b >= 0x7F || b is (byte)'"' or (byte)'<' or (byte)'>' or (byte)'\'')
            {
                sb.Append('%').Append(b.ToString("X2", CultureInfo.InvariantCulture));
            }
            else
            {
                sb.Append((char)b);
            }
        }
        return sb.ToString();
    }

    // ---- days ----------------------------------------------------------------

    private static long FloorDiv(long a, long b) => (a - (((a % b) + b) % b)) / b;

    /// <summary>Days from 1970-01-01 of a proleptic Gregorian date.</summary>
    public static long DaysFromCivil(long y, int m, int d)
    {
        y -= m <= 2 ? 1 : 0;
        var era = FloorDiv(y, 400);
        var yoe = y - (era * 400);
        var doy = (((153 * (m + (m > 2 ? -3 : 9))) + 2) / 5) + d - 1;
        var doe = (yoe * 365) + (yoe / 4) - (yoe / 100) + doy;
        return (era * 146097) + doe - 719468;
    }

    public static int DaysInMonth(long y, int m)
    {
        var leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
        return m == 2 && leap ? 29 : MonthDays[m - 1];
    }

    private static (long Year, int Month, int Day) CivilFromDays(long days)
    {
        var z = days + 719468;
        var era = FloorDiv(z, 146097);
        var doe = z - (era * 146097);
        var yoe = (doe - (doe / 1460) + (doe / 36524) - (doe / 146096)) / 365;
        var y = yoe + (era * 400);
        var doy = doe - ((365 * yoe) + (yoe / 4) - (yoe / 100));
        var mp = ((5 * doy) + 2) / 153;
        var d = (int)(doy - (((153 * mp) + 2) / 5) + 1);
        var m = (int)(mp < 10 ? mp + 3 : mp - 9);
        return (y + (m <= 2 ? 1 : 0), m, d);
    }

    private static string Year(long y) =>
        y is >= 0 and <= 9999
            ? y.ToString("D4", CultureInfo.InvariantCulture)
            : (y < 0 ? "-" : "+") + Math.Abs(y).ToString("D6", CultureInfo.InvariantCulture);

    /// <summary>
    /// <c>new Date(ms).toISOString().slice(0, 10)</c>: a year outside 0 to 9999 is
    /// written with a sign and six digits, so the slice cuts the day off.
    /// </summary>
    public static string IsoDay(long ms)
    {
        var (y, m, d) = CivilFromDays(FloorDiv(ms, DayMs));
        var text = string.Create(CultureInfo.InvariantCulture, $"{Year(y)}-{m:D2}-{d:D2}");
        return text.Length > 10 ? text[..10] : text;
    }

    /// <summary><c>new Date(ms).toISOString()</c>.</summary>
    public static string IsoTime(long ms)
    {
        var (y, m, d) = CivilFromDays(FloorDiv(ms, DayMs));
        var rest = ms - (FloorDiv(ms, DayMs) * DayMs);
        return string.Create(
            CultureInfo.InvariantCulture,
            $"{Year(y)}-{m:D2}-{d:D2}T{rest / 3_600_000:D2}:{rest / 60_000 % 60:D2}:{rest / 1000 % 60:D2}.{rest % 1000:D3}Z");
    }
}
