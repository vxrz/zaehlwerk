using System.Globalization;
using System.Runtime.CompilerServices;
using System.Text;

namespace Zaehlwerk.Internal;

/// <summary>
/// An object as JavaScript holds it: keys in insertion order. The compliance
/// description and the profiles document are trees of <see cref="JObject"/>,
/// <see cref="List{T}"/> of object, <see cref="string"/>, <see cref="double"/>,
/// <see cref="bool"/> and <c>null</c>.
/// </summary>
internal sealed class JObject
{
    private readonly List<string> _keys = [];
    private readonly Dictionary<string, object?> _values = new(StringComparer.Ordinal);

    public IReadOnlyList<string> Keys => _keys;

    public bool Has(string key) => _values.ContainsKey(key);

    public object? this[string key]
    {
        get => _values.GetValueOrDefault(key);
        set
        {
            if (!_values.ContainsKey(key))
            {
                _keys.Add(key);
            }
            _values[key] = value;
        }
    }

    public void Remove(string key)
    {
        if (_values.Remove(key))
        {
            _keys.Remove(key);
        }
    }

    public JObject Copy()
    {
        var copy = new JObject();
        foreach (var key in _keys)
        {
            copy[key] = _values[key];
        }
        return copy;
    }
}

/// <summary>JavaScript behaviours the SDK must reproduce exactly.</summary>
internal static class Js
{
    /// <summary>
    /// <c>JSON.stringify(value)</c> with no indentation: key order as a
    /// JavaScript object holds it, number forms and escapes as in
    /// ECMAScript. Non-ASCII text and <c>&lt;&gt;&amp;</c> are written as they are.
    /// </summary>
    public static string Stringify(object? value)
    {
        var sb = new StringBuilder();
        Write(sb, value, canonical: false);
        return sb.ToString();
    }

    /// <summary>JSON with keys sorted by UTF-16 code unit at every level and no white space.</summary>
    public static string CanonicalJson(object? value)
    {
        var sb = new StringBuilder();
        Write(sb, value, canonical: true);
        return sb.ToString();
    }

    private static void Write(StringBuilder sb, object? value, bool canonical)
    {
        // A tree too deep for the stack throws, as JSON.stringify throws a RangeError.
        RuntimeHelpers.EnsureSufficientExecutionStack();
        switch (value)
        {
            case null:
                sb.Append("null");
                break;
            case string s:
                WriteString(sb, s);
                break;
            case bool b:
                sb.Append(b ? "true" : "false");
                break;
            case int i:
                sb.Append(i.ToString(CultureInfo.InvariantCulture));
                break;
            case double d:
                sb.Append(double.IsFinite(d) ? NumberToString(d) : "null");
                break;
            case JObject o:
                WriteObject(sb, o, canonical);
                break;
            case IEnumerable<object?> list:
                sb.Append('[');
                var first = true;
                foreach (var item in list)
                {
                    if (!first)
                    {
                        sb.Append(',');
                    }
                    first = false;
                    Write(sb, item, canonical);
                }
                sb.Append(']');
                break;
            default:
                throw new ArgumentException($"cannot write a {value.GetType()} as JSON", nameof(value));
        }
    }

    private static void WriteObject(StringBuilder sb, JObject o, bool canonical)
    {
        var keys = canonical
            ? o.Keys.Order(StringComparer.Ordinal).ToList()
            : PropertyOrder(o.Keys);
        sb.Append('{');
        for (var i = 0; i < keys.Count; i++)
        {
            if (i > 0)
            {
                sb.Append(',');
            }
            WriteString(sb, keys[i]);
            sb.Append(':');
            Write(sb, o[keys[i]], canonical);
        }
        sb.Append('}');
    }

    /// <summary>
    /// The order JavaScript lists an object's keys in: array indices
    /// (<c>"0"</c> to <c>"4294967294"</c>) ascending, then the rest as inserted.
    /// </summary>
    public static List<string> PropertyOrder(IReadOnlyList<string> keys)
    {
        var indices = new List<(uint Index, string Key)>();
        var rest = new List<string>();
        foreach (var key in keys)
        {
            if (IsArrayIndex(key, out var index))
            {
                indices.Add((index, key));
            }
            else
            {
                rest.Add(key);
            }
        }
        indices.Sort((a, b) => a.Index.CompareTo(b.Index));
        return [.. indices.Select(x => x.Key), .. rest];
    }

    private static bool IsArrayIndex(string key, out uint index)
    {
        index = 0;
        if (key.Length == 0 || key.Length > 10 || (key.Length > 1 && key[0] == '0'))
        {
            return false;
        }
        foreach (var c in key)
        {
            if (c is < '0' or > '9')
            {
                return false;
            }
        }
        return uint.TryParse(key, NumberStyles.None, CultureInfo.InvariantCulture, out index) && index != uint.MaxValue;
    }

    private static void WriteString(StringBuilder sb, string s)
    {
        sb.Append('"');
        for (var i = 0; i < s.Length; i++)
        {
            var c = s[i];
            switch (c)
            {
                case '"':
                    sb.Append("\\\"");
                    break;
                case '\\':
                    sb.Append("\\\\");
                    break;
                case '\b':
                    sb.Append("\\b");
                    break;
                case '\f':
                    sb.Append("\\f");
                    break;
                case '\n':
                    sb.Append("\\n");
                    break;
                case '\r':
                    sb.Append("\\r");
                    break;
                case '\t':
                    sb.Append("\\t");
                    break;
                default:
                    if (c < 0x20)
                    {
                        AppendEscape(sb, c);
                    }
                    else if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1]))
                    {
                        sb.Append(c).Append(s[i + 1]);
                        i++;
                    }
                    else if (char.IsSurrogate(c))
                    {
                        // A lone surrogate is written as an escape, as JSON.stringify does.
                        AppendEscape(sb, c);
                    }
                    else
                    {
                        sb.Append(c);
                    }
                    break;
            }
        }
        sb.Append('"');
    }

    private static void AppendEscape(StringBuilder sb, char c) =>
        sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));

    /// <summary>ECMAScript <c>Number::toString</c> for a finite number.</summary>
    public static string NumberToString(double d)
    {
        if (d == 0)
        {
            return "0";
        }
        if (d < 0)
        {
            return "-" + NumberToString(-d);
        }

        // The shortest digits that read back as d: value = 0.digits x 10^n.
        var shortest = d.ToString("R", CultureInfo.InvariantCulture);
        var exponent = 0;
        var mantissa = shortest;
        var e = shortest.IndexOfAny(['E', 'e']);
        if (e >= 0)
        {
            exponent = int.Parse(shortest.AsSpan(e + 1), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
            mantissa = shortest[..e];
        }
        var dot = mantissa.IndexOf('.', StringComparison.Ordinal);
        var intPart = dot < 0 ? mantissa : mantissa[..dot];
        var fraction = dot < 0 ? string.Empty : mantissa[(dot + 1)..];
        var all = intPart + fraction;
        var n = intPart.Length + exponent;
        var trimmed = all.TrimStart('0');
        n -= all.Length - trimmed.Length;
        var digits = trimmed.TrimEnd('0');
        var k = digits.Length;

        if (k <= n && n <= 21)
        {
            return digits + new string('0', n - k);
        }
        if (0 < n && n <= 21)
        {
            return digits[..n] + "." + digits[n..];
        }
        if (-6 < n && n <= 0)
        {
            return "0." + new string('0', -n) + digits;
        }
        var exp = n - 1;
        var sign = exp < 0 ? "-" : "+";
        var abs = Math.Abs(exp).ToString(CultureInfo.InvariantCulture);
        return k == 1
            ? $"{digits}e{sign}{abs}"
            : $"{digits[0]}.{digits[1..]}e{sign}{abs}";
    }

    /// <summary>
    /// Whether <c>String.prototype.trim()</c> would leave nothing: JavaScript's
    /// white space and line terminators, which differ from .NET's at U+0085 and U+FEFF.
    /// </summary>
    public static bool IsBlank(string s)
    {
        foreach (var c in s)
        {
            var space = c == '﻿' || (char.IsWhiteSpace(c) && c != '\u0085');
            if (!space)
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>Whether <c>\s</c> and <c>trim()</c> count <paramref name="c"/> as white space.</summary>
    public static bool IsSpace(char c) => c == '﻿' || (char.IsWhiteSpace(c) && c != '\u0085');

    /// <summary>
    /// <c>Number(text)</c> for text: the trimmed text as a decimal literal (with an
    /// optional sign, <c>Infinity</c> and an exponent), <c>0x</c>, <c>0o</c> or <c>0b</c> digits,
    /// or 0 when it is empty; NaN for anything else.
    /// </summary>
    public static double ToNumber(string text)
    {
        var s = TrimJs(text);
        if (s.Length == 0)
        {
            return 0;
        }
        if (s.Length > 2 && s[0] == '0' && char.ToLowerInvariant(s[1]) is 'x' or 'o' or 'b')
        {
            var radix = char.ToLowerInvariant(s[1]) switch { 'x' => 16, 'o' => 8, _ => 2 };
            double n = 0;
            foreach (var c in s[2..])
            {
                var digit = c is >= '0' and <= '9' ? c - '0' : c is >= 'a' and <= 'f' ? c - 'a' + 10 : c is >= 'A' and <= 'F' ? c - 'A' + 10 : 99;
                if (digit >= radix)
                {
                    return double.NaN;
                }
                n = (n * radix) + digit;
            }
            return n;
        }
        var sign = 1.0;
        var body = s;
        if (body[0] is '+' or '-')
        {
            sign = body[0] == '-' ? -1.0 : 1.0;
            body = body[1..];
        }
        if (body == "Infinity")
        {
            return sign * double.PositiveInfinity;
        }
        return DecimalLiteral(body)
            ? sign * double.Parse(body, NumberStyles.Float, CultureInfo.InvariantCulture)
            : double.NaN;
    }

    /// <summary><c>digits[.digits][e[+-]digits]</c> or <c>.digits[...]</c>, ASCII only.</summary>
    private static bool DecimalLiteral(string s)
    {
        var i = 0;
        var digits = 0;
        while (i < s.Length && s[i] is >= '0' and <= '9')
        {
            i++;
            digits++;
        }
        if (i < s.Length && s[i] == '.')
        {
            i++;
            while (i < s.Length && s[i] is >= '0' and <= '9')
            {
                i++;
                digits++;
            }
        }
        if (digits == 0)
        {
            return false;
        }
        if (i < s.Length && s[i] is 'e' or 'E')
        {
            i++;
            if (i < s.Length && s[i] is '+' or '-')
            {
                i++;
            }
            var exp = 0;
            while (i < s.Length && s[i] is >= '0' and <= '9')
            {
                i++;
                exp++;
            }
            if (exp == 0)
            {
                return false;
            }
        }
        return i == s.Length;
    }

    /// <summary><c>String.prototype.trim()</c>.</summary>
    public static string TrimJs(string s)
    {
        static bool Space(char c) => c == '\uFEFF' || (char.IsWhiteSpace(c) && c != '\u0085');
        var start = 0;
        var end = s.Length;
        while (start < end && Space(s[start]))
        {
            start++;
        }
        while (end > start && Space(s[end - 1]))
        {
            end--;
        }
        return s[start..end];
    }

    /// <summary>The strings sorted by UTF-16 code unit, without repeats (<c>[...new Set(list)].sort()</c>).</summary>
    public static List<string> SortedUnique(IEnumerable<string> list) =>
        [.. list.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal)];
}
