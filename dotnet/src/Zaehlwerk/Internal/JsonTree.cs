using System.Text.Json;

namespace Zaehlwerk.Internal;

/// <summary>Reads JSON text into the tree <see cref="Js"/> writes, keeping the order of keys.</summary>
internal static class JsonTree
{
    /// <summary>Parses JSON text. Numbers become <see cref="double"/>, as in JavaScript.</summary>
    /// <exception cref="JsonException">The text is not valid JSON.</exception>
    public static object? Parse(ReadOnlyMemory<byte> utf8)
    {
        using var doc = JsonDocument.Parse(utf8);
        return Convert(doc.RootElement);
    }

    /// <summary>Parses JSON text.</summary>
    /// <exception cref="JsonException">The text is not valid JSON.</exception>
    public static object? Parse(string text)
    {
        using var doc = JsonDocument.Parse(text);
        return Convert(doc.RootElement);
    }

    private static object? Convert(JsonElement e)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.Object:
                var o = new JObject();
                foreach (var property in e.EnumerateObject())
                {
                    o[property.Name] = Convert(property.Value);
                }
                return o;
            case JsonValueKind.Array:
                return e.EnumerateArray().Select(Convert).ToList();
            case JsonValueKind.String:
                return e.GetString();
            case JsonValueKind.Number:
                return e.GetDouble();
            case JsonValueKind.True:
                return true;
            case JsonValueKind.False:
                return false;
            default:
                return null;
        }
    }
}
