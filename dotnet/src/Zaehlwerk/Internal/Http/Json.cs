using System.Text;

namespace Zaehlwerk.Internal.Http;

/// <summary>Builds the handler's answers with headers in the order the TypeScript handler sets them.</summary>
internal static class Json
{
    /// <summary>
    /// Header pairs as a JavaScript object spread gives them: a later value replaces an
    /// earlier one of the same name and keeps its place.
    /// </summary>
    public static List<KeyValuePair<string, string>> Merge(params IEnumerable<KeyValuePair<string, string>>[] parts)
    {
        var list = new List<KeyValuePair<string, string>>();
        foreach (var (name, value) in parts.SelectMany(p => p))
        {
            var at = list.FindIndex(h => h.Key == name);
            if (at >= 0)
            {
                list[at] = new(name, value);
            }
            else
            {
                list.Add(new(name, value));
            }
        }
        return list;
    }

    /// <summary>A JSON answer with <c>cache-control: no-store</c>.</summary>
    public static HttpResponse Make(object? body, int status = 200, IEnumerable<KeyValuePair<string, string>>? extra = null) =>
        new(
            status,
            Merge(
                [new("content-type", "application/json; charset=utf-8"), new("cache-control", "no-store")],
                extra ?? []),
            Encoding.UTF8.GetBytes(Js.Stringify(body)));

    /// <summary>An answer of the collector: no store, a JSON body only when there is one.</summary>
    public static HttpResponse Reply(int status, object? body = null, IEnumerable<KeyValuePair<string, string>>? extra = null) =>
        new(
            status,
            Merge(
                [new("cache-control", "no-store")],
                body is null ? [] : [new("content-type", "application/json; charset=utf-8")],
                extra ?? []),
            body is null ? [] : Encoding.UTF8.GetBytes(Js.Stringify(body)));
}
