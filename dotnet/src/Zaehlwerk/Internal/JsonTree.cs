using System.Globalization;
using System.Text;
using System.Text.Json;

namespace Zaehlwerk.Internal;

/// <summary>
/// Reads JSON text into the tree <see cref="Js"/> writes, keeping the order of
/// keys, as JavaScript's <c>JSON.parse</c> does: a <c>\u</c> escape is one UTF-16
/// code unit, so a lone surrogate is read as it is; there is no depth limit (the
/// reader keeps its own stack); a repeated key keeps its first position and its
/// last value.
/// </summary>
internal static class JsonTree
{
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>Parses UTF-8 JSON text. Numbers become <see cref="double"/>, as in JavaScript.</summary>
    /// <exception cref="JsonException">The text is not valid UTF-8 or not valid JSON.</exception>
    public static object? Parse(ReadOnlyMemory<byte> utf8)
    {
        string text;
        try
        {
            text = StrictUtf8.GetString(utf8.Span);
        }
        catch (DecoderFallbackException e)
        {
            throw new JsonException("the text is not valid UTF-8", e);
        }
        return Parse(text);
    }

    /// <summary>Parses JSON text. Numbers become <see cref="double"/>, as in JavaScript.</summary>
    /// <exception cref="JsonException">The text is not valid JSON.</exception>
    public static object? Parse(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        return new Reader(text).Document();
    }

    private sealed class Reader(string text)
    {
        private int _at;

        public object? Document()
        {
            // Containers being filled, with the key whose value is being read.
            var open = new List<(object Container, string? Key)>();
            Space();
            while (true)
            {
                object? value;
                switch (Peek())
                {
                    case '{':
                        _at++;
                        Space();
                        if (Peek() == '}')
                        {
                            _at++;
                            value = new JObject();
                            break;
                        }
                        open.Add((new JObject(), Key()));
                        continue;
                    case '[':
                        _at++;
                        Space();
                        if (Peek() == ']')
                        {
                            _at++;
                            value = new List<object?>();
                            break;
                        }
                        open.Add((new List<object?>(), null));
                        continue;
                    default:
                        value = Scalar();
                        break;
                }
                // Hand the value to its container; close every container that ends here.
                while (true)
                {
                    if (open.Count == 0)
                    {
                        Space();
                        return _at == text.Length ? value : throw Fail("unexpected text after the value");
                    }
                    var (container, key) = open[^1];
                    Space();
                    if (container is JObject o)
                    {
                        o[key!] = value;
                        if (Peek() == ',')
                        {
                            _at++;
                            Space();
                            open[^1] = (o, Key());
                            break;
                        }
                        Expect('}');
                    }
                    else
                    {
                        var list = (List<object?>)container;
                        list.Add(value);
                        if (Peek() == ',')
                        {
                            _at++;
                            Space();
                            break;
                        }
                        Expect(']');
                    }
                    open.RemoveAt(open.Count - 1);
                    value = container;
                }
            }
        }

        private int Peek() => _at < text.Length ? text[_at] : -1;

        private void Space()
        {
            while (_at < text.Length && text[_at] is ' ' or '\t' or '\n' or '\r')
            {
                _at++;
            }
        }

        private void Expect(char c)
        {
            if (Peek() != c)
            {
                throw Fail($"expected '{c}'");
            }
            _at++;
        }

        /// <summary>A key, its colon and the space after it.</summary>
        private string Key()
        {
            if (Peek() != '"')
            {
                throw Fail("expected a key");
            }
            var key = String();
            Space();
            Expect(':');
            Space();
            return key;
        }

        private object? Scalar()
        {
            switch (Peek())
            {
                case '"':
                    return String();
                case 't':
                    Word("true");
                    return true;
                case 'f':
                    Word("false");
                    return false;
                case 'n':
                    Word("null");
                    return null;
                case '-' or (>= '0' and <= '9'):
                    return Number();
                default:
                    throw Fail("expected a value");
            }
        }

        private void Word(string word)
        {
            if (string.CompareOrdinal(text, _at, word, 0, word.Length) != 0)
            {
                throw Fail($"expected {word}");
            }
            _at += word.Length;
        }

        private double Number()
        {
            var start = _at;
            if (Peek() == '-')
            {
                _at++;
            }
            if (Peek() == '0')
            {
                _at++;
            }
            else if (!Digits())
            {
                throw Fail("expected a digit");
            }
            if (Peek() == '.')
            {
                _at++;
                if (!Digits())
                {
                    throw Fail("expected a digit after the point");
                }
            }
            if (Peek() is 'e' or 'E')
            {
                _at++;
                if (Peek() is '+' or '-')
                {
                    _at++;
                }
                if (!Digits())
                {
                    throw Fail("expected a digit in the exponent");
                }
            }
            // Correctly rounded, and out of range gives an infinity, as in JavaScript.
            return double.Parse(text.AsSpan(start, _at - start), NumberStyles.Float, CultureInfo.InvariantCulture);
        }

        private bool Digits()
        {
            var start = _at;
            while (Peek() is >= '0' and <= '9')
            {
                _at++;
            }
            return _at > start;
        }

        private string String()
        {
            _at++;
            var sb = new StringBuilder();
            while (true)
            {
                if (_at >= text.Length)
                {
                    throw Fail("unterminated string");
                }
                var c = text[_at++];
                if (c == '"')
                {
                    return sb.ToString();
                }
                if (c < 0x20)
                {
                    throw Fail("control character in a string");
                }
                if (c != '\\')
                {
                    sb.Append(c);
                    continue;
                }
                var e = Peek();
                _at++;
                switch (e)
                {
                    case '"':
                    case '\\':
                    case '/':
                        sb.Append((char)e);
                        break;
                    case 'b':
                        sb.Append('\b');
                        break;
                    case 'f':
                        sb.Append('\f');
                        break;
                    case 'n':
                        sb.Append('\n');
                        break;
                    case 'r':
                        sb.Append('\r');
                        break;
                    case 't':
                        sb.Append('\t');
                        break;
                    case 'u':
                        if (_at + 4 > text.Length || !ushort.TryParse(text.AsSpan(_at, 4), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var unit))
                        {
                            throw Fail("bad \\u escape");
                        }
                        // One UTF-16 code unit, a lone surrogate included.
                        sb.Append((char)unit);
                        _at += 4;
                        break;
                    default:
                        throw Fail("bad escape");
                }
            }
        }

        private JsonException Fail(string what) =>
            new($"invalid JSON at position {_at.ToString(CultureInfo.InvariantCulture)}: {what}");
    }
}
