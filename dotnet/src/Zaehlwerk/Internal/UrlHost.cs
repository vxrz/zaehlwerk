using System.Globalization;
using System.Numerics;
using System.Text;

namespace Zaehlwerk.Internal;

/// <summary>
/// The host of an absolute URL as the WHATWG URL Standard parses it, which is
/// what <c>new URL(value).hostname</c> returns in the TypeScript SDK: IPv4
/// number forms, percent-decoded and IDNA-mapped hosts, IPv6 in brackets,
/// and a refusal for anything the standard refuses.
/// </summary>
internal static class UrlHost
{
    private static readonly string[] Special = ["http", "https", "ws", "wss", "ftp", "file"];

    /// <summary>The lower-case hostname, or null if the URL does not parse, has no host or an empty one.</summary>
    public static string? Parse(string input) => Parse(input, forOrigin: false);

    /// <summary>
    /// <c>new URL(input).host.toLowerCase()</c>: the host with its port, which is left
    /// out when it is the scheme's default (<c>:443</c> for https). An empty host is
    /// the empty string; null if the URL does not parse.
    /// </summary>
    public static string? HostWithPort(string input) => Parse(input, forOrigin: true);

    /// <summary>The scheme's default port, as the URL standard lists them; null for none.</summary>
    public static string? DefaultPort(string scheme) => scheme switch
    {
        "http" or "ws" => "80",
        "https" or "wss" => "443",
        "ftp" => "21",
        _ => null,
    };

    private static string? Parse(string input, bool forOrigin)
    {
        // Leading and trailing C0 controls and spaces go, tabs and line breaks everywhere.
        var s = input.Trim(Enumerable.Range(0, 0x21).Select(i => (char)i).ToArray());
        s = s.Replace("\t", string.Empty, StringComparison.Ordinal)
            .Replace("\n", string.Empty, StringComparison.Ordinal)
            .Replace("\r", string.Empty, StringComparison.Ordinal);

        var colon = SchemeEnd(s);
        if (colon < 0)
        {
            return null;
        }
        var scheme = Ingestor.AsciiLower(s[..colon]);
        var isSpecial = Special.Contains(scheme);
        var rest = s[(colon + 1)..];

        if (isSpecial)
        {
            var i = 0;
            if (scheme == "file")
            {
                // file: has a host only after two slashes.
                if (!(rest.Length >= 2 && IsSlash(rest[0], true) && IsSlash(rest[1], true)))
                {
                    return null;
                }
                i = 2;
            }
            else
            {
                while (i < rest.Length && IsSlash(rest[i], true))
                {
                    i++;
                }
            }
            rest = rest[i..];
        }
        else
        {
            if (!rest.StartsWith("//", StringComparison.Ordinal))
            {
                // No authority: the host is empty.
                return forOrigin ? string.Empty : null;
            }
            rest = rest[2..];
        }

        var end = rest.IndexOfAny(isSpecial ? ['/', '\\', '?', '#'] : ['/', '?', '#']);
        var authority = end < 0 ? rest : rest[..end];
        var at = authority.LastIndexOf('@');
        if (at >= 0)
        {
            authority = authority[(at + 1)..];
        }
        var credentials = at >= 0;
        if (!SplitHostPort(authority, out var host, out var hasPort, out var port))
        {
            return null;
        }
        if (hasPort && port.Length > 0 && !PortValid(port))
        {
            return null;
        }
        if (host.Length == 0)
        {
            // An empty host is no host; with a port or credentials it is also refused.
            if (!forOrigin || (isSpecial && scheme != "file") || credentials || (hasPort && port.Length > 0))
            {
                return null;
            }
            return string.Empty;
        }
        var parsed = isSpecial ? ParseSpecialHost(host) : ParseOpaqueHost(host);
        if (parsed is null)
        {
            return null;
        }
        if (scheme == "file" && parsed == "localhost")
        {
            return forOrigin ? string.Empty : null;
        }
        parsed = Ingestor.AsciiLower(parsed);
        if (!forOrigin)
        {
            return parsed.Length == 0 ? null : parsed;
        }
        if (hasPort && port.Length > 0)
        {
            var number = port.TrimStart('0');
            number = number.Length == 0 ? "0" : number;
            if (DefaultPort(scheme) != number)
            {
                return $"{parsed}:{number}";
            }
        }
        return parsed;
    }

    private static bool IsSlash(char c, bool special) => c == '/' || (special && c == '\\');

    /// <summary>The index of the ':' that ends a valid scheme, or -1.</summary>
    private static int SchemeEnd(string s)
    {
        if (s.Length == 0 || !char.IsAsciiLetter(s[0]))
        {
            return -1;
        }
        for (var i = 1; i < s.Length; i++)
        {
            if (s[i] == ':')
            {
                return i;
            }
            if (!(char.IsAsciiLetterOrDigit(s[i]) || s[i] is '+' or '-' or '.'))
            {
                return -1;
            }
        }
        return -1;
    }

    private static bool SplitHostPort(string authority, out string host, out bool hasPort, out string port)
    {
        host = authority;
        hasPort = false;
        port = string.Empty;
        var inBrackets = false;
        for (var i = 0; i < authority.Length; i++)
        {
            var c = authority[i];
            if (c == '[')
            {
                inBrackets = true;
            }
            else if (c == ']')
            {
                inBrackets = false;
            }
            else if (c == ':' && !inBrackets)
            {
                host = authority[..i];
                hasPort = true;
                port = authority[(i + 1)..];
                return true;
            }
        }
        return true;
    }

    private static bool PortValid(string port)
    {
        if (!port.All(char.IsAsciiDigit))
        {
            return false;
        }
        var trimmed = port.TrimStart('0');
        return trimmed.Length == 0 || (trimmed.Length <= 5 && int.Parse(trimmed, CultureInfo.InvariantCulture) <= 65535);
    }

    private static string? ParseSpecialHost(string host)
    {
        if (host.StartsWith('['))
        {
            return host.EndsWith(']') ? ParseIPv6(host[1..^1]) : null;
        }
        var decoded = PercentDecode(host);
        var ascii = DomainToAscii(decoded);
        if (ascii is null || ascii.Length == 0)
        {
            return null;
        }
        if (ascii.Any(c => c <= 0x20 || c == 0x7F || "#/:<>?@[\\]^|%".Contains(c, StringComparison.Ordinal)))
        {
            return null;
        }
        return EndsInNumber(ascii) ? ParseIPv4(ascii) : ascii;
    }

    private static string? ParseOpaqueHost(string host)
    {
        if (host.StartsWith('['))
        {
            return host.EndsWith(']') ? ParseIPv6(host[1..^1]) : null;
        }
        if (host.Any(c => c <= 0x20 || "#/:<>?@[\\]^|".Contains(c, StringComparison.Ordinal)))
        {
            return null;
        }
        var sb = new StringBuilder();
        foreach (var b in Encoding.UTF8.GetBytes(host))
        {
            if (b < 0x20 || b > 0x7E)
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

    private static string PercentDecode(string s)
    {
        var bytes = Encoding.UTF8.GetBytes(s);
        var output = new List<byte>(bytes.Length);
        for (var i = 0; i < bytes.Length; i++)
        {
            if (bytes[i] == '%' && i + 2 < bytes.Length &&
                Uri.IsHexDigit((char)bytes[i + 1]) && Uri.IsHexDigit((char)bytes[i + 2]))
            {
                output.Add((byte)((Uri.FromHex((char)bytes[i + 1]) << 4) | Uri.FromHex((char)bytes[i + 2])));
                i += 2;
            }
            else
            {
                output.Add(bytes[i]);
            }
        }
        return new UTF8Encoding(false, false).GetString([.. output]);
    }

    /// <summary>UTS 46 non-transitional processing without DNS length checks, label by label so that empty labels survive.</summary>
    private static string? DomainToAscii(string domain)
    {
        var dotted = domain.Replace('。', '.').Replace('．', '.').Replace('｡', '.');
        var labels = dotted.Split('.');
        var idn = new IdnMapping { AllowUnassigned = true, UseStd3AsciiRules = false };
        var result = new List<string>(labels.Length);
        foreach (var label in labels)
        {
            if (label.All(c => c < 0x80))
            {
                result.Add(Ingestor.AsciiLower(label));
                continue;
            }
            try
            {
                result.Add(idn.GetAscii(label.Normalize(NormalizationForm.FormKC)));
            }
            catch (ArgumentException)
            {
                return null;
            }
        }
        return string.Join('.', result);
    }

    private static bool EndsInNumber(string host)
    {
        var parts = host.Split('.').ToList();
        if (parts[^1].Length == 0)
        {
            if (parts.Count == 1)
            {
                return false;
            }
            parts.RemoveAt(parts.Count - 1);
        }
        var last = parts[^1];
        if (last.Length > 0 && last.All(char.IsAsciiDigit))
        {
            return true;
        }
        return ParseIPv4Number(last) is not null;
    }

    private static BigInteger? ParseIPv4Number(string input)
    {
        if (input.Length == 0)
        {
            return null;
        }
        var radix = 10;
        var s = input;
        if (s.Length >= 2 && s[0] == '0' && s[1] is 'x' or 'X')
        {
            s = s[2..];
            radix = 16;
        }
        else if (s.Length >= 2 && s[0] == '0')
        {
            s = s[1..];
            radix = 8;
        }
        if (s.Length == 0)
        {
            return BigInteger.Zero;
        }
        BigInteger value = 0;
        foreach (var c in s)
        {
            var d = c is >= '0' and <= '9' ? c - '0' : c is >= 'a' and <= 'f' ? c - 'a' + 10 : c is >= 'A' and <= 'F' ? c - 'A' + 10 : 99;
            if (d >= radix)
            {
                return null;
            }
            value = (value * radix) + d;
        }
        return value;
    }

    private static string? ParseIPv4(string host)
    {
        var parts = host.Split('.').ToList();
        if (parts[^1].Length == 0 && parts.Count > 1)
        {
            parts.RemoveAt(parts.Count - 1);
        }
        if (parts.Count > 4)
        {
            return null;
        }
        var numbers = new List<BigInteger>();
        foreach (var part in parts)
        {
            if (ParseIPv4Number(part) is not { } n)
            {
                return null;
            }
            numbers.Add(n);
        }
        for (var i = 0; i < numbers.Count - 1; i++)
        {
            if (numbers[i] > 255)
            {
                return null;
            }
        }
        if (numbers[^1] >= BigInteger.Pow(256, 5 - numbers.Count))
        {
            return null;
        }
        var ipv4 = numbers[^1];
        for (var i = 0; i < numbers.Count - 1; i++)
        {
            ipv4 += numbers[i] * BigInteger.Pow(256, 3 - i);
        }
        var v = (uint)ipv4;
        return $"{v >> 24}.{(v >> 16) & 255}.{(v >> 8) & 255}.{v & 255}";
    }

    /// <summary>The serialized IPv6 address in brackets (longest run of zero pieces compressed), or null.</summary>
    private static string? ParseIPv6(string text)
    {
        if (text.Contains('%', StringComparison.Ordinal) || !text.Contains(':', StringComparison.Ordinal) ||
            !System.Net.IPAddress.TryParse(text, out var ip) ||
            ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetworkV6)
        {
            return null;
        }
        var bytes = ip.GetAddressBytes();
        var pieces = new int[8];
        for (var i = 0; i < 8; i++)
        {
            pieces[i] = (bytes[2 * i] << 8) | bytes[(2 * i) + 1];
        }
        int bestStart = -1, bestLen = 0;
        for (var i = 0; i < 8;)
        {
            if (pieces[i] != 0)
            {
                i++;
                continue;
            }
            var j = i;
            while (j < 8 && pieces[j] == 0)
            {
                j++;
            }
            if (j - i > bestLen)
            {
                bestStart = i;
                bestLen = j - i;
            }
            i = j;
        }
        if (bestLen < 2)
        {
            bestStart = -1;
        }
        var sb = new StringBuilder("[");
        for (var i = 0; i < 8; i++)
        {
            if (i == bestStart)
            {
                sb.Append(i == 0 ? "::" : ":");
                i += bestLen - 1;
                continue;
            }
            sb.Append(pieces[i].ToString("x", CultureInfo.InvariantCulture));
            if (i != 7)
            {
                sb.Append(':');
            }
        }
        return sb.Append(']').ToString();
    }
}
