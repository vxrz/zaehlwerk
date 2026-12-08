using System.Security.Cryptography;
using System.Text;

namespace Zaehlwerk.Internal.Http;

/// <summary>The dashboard's own paths under <c>basePath</c> (spec "Dashboard").</summary>
internal enum DashboardFile
{
    Page,
    Script,
    Theme,
    Redirect,
}

/// <summary>
/// The dashboard's paths for one configuration, and how to answer them: the page,
/// the prebuilt bundle from the embedded files, the theme and the redirect to the
/// page. They are public static files, the data stays behind <c>Authorize</c>.
/// The paths are a fixed set matched exactly and the only resource ever read is the
/// bundle's own name, so a request cannot name another file.
/// </summary>
internal sealed class DashboardFiles
{
    private const string Bundle = "zaehlwerk-dashboard.js";

    private static readonly string Csp = string.Join(
        "; ",
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "connect-src 'self'",
        "img-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'");

    private sealed record Asset(byte[] Body, string Type, string ETag);

    private readonly string _prefix;
    private readonly byte[] _page;
    private readonly Asset? _theme;
    private readonly Dictionary<string, DashboardFile> _paths;
    private readonly Func<byte[]> _bundle;
    private readonly object _lock = new();
    private Asset? _script;

    public DashboardFiles(string basePath, DashboardOptions? dashboard, Func<byte[]>? bundle = null)
    {
        _prefix = basePath == "/" ? string.Empty : basePath;
        _bundle = bundle ?? (() => Assets.Read(Bundle));
        var theme = dashboard?.Theme;
        _theme = theme is { Count: > 0 } ? Make(Encoding.UTF8.GetBytes(ThemeCss(theme)), "text/css; charset=utf-8") : null;
        _page = Encoding.UTF8.GetBytes(PageHtml(dashboard));
        _paths = new Dictionary<string, DashboardFile>(StringComparer.Ordinal)
        {
            [$"{_prefix}/"] = DashboardFile.Page,
            [$"{_prefix}/dashboard.js"] = DashboardFile.Script,
        };
        if (_theme is not null)
        {
            _paths[$"{_prefix}/theme.css"] = DashboardFile.Theme;
        }
        if (_prefix.Length > 0)
        {
            _paths[_prefix] = DashboardFile.Redirect;
        }
    }

    /// <summary>The file a path names, matched exactly as sent, or null.</summary>
    public DashboardFile? Match(string path) => _paths.TryGetValue(path, out var file) ? file : null;

    private static Asset Make(byte[] body, string type)
    {
        var hash = Convert.ToBase64String(SHA256.HashData(body)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        return new Asset(body, type, $"\"{hash[..32]}\"");
    }

    /// <summary>Escapes text for HTML content and double-quoted attribute values.</summary>
    public static string EscapeHtml(string text)
    {
        var sb = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            sb.Append(c switch
            {
                '&' => "&amp;",
                '<' => "&lt;",
                '>' => "&gt;",
                '"' => "&quot;",
                '\'' => "&#39;",
                _ => c.ToString(),
            });
        }
        return sb.ToString();
    }

    /// <summary>The HTML page: no inline script or style, relative URLs only.</summary>
    public static string PageHtml(DashboardOptions? dashboard)
    {
        var locale = dashboard?.Locale == Locale.De ? "de" : "en";
        var title = EscapeHtml(dashboard?.Title ?? "Analytics");
        var theme = dashboard?.Theme is { Count: > 0 };
        var noscript = locale == "de" ? "Dieses Dashboard braucht JavaScript." : "This dashboard needs JavaScript.";
        var lines = new List<string>
        {
            "<!doctype html>",
            $"<html lang=\"{locale}\">",
            "<head>",
            "<meta charset=\"utf-8\">",
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
            "<meta name=\"color-scheme\" content=\"light dark\">",
            $"<title>{title}</title>",
        };
        if (theme)
        {
            lines.Add("<link rel=\"stylesheet\" href=\"theme.css\">");
        }
        lines.AddRange(
        [
            "<script type=\"module\" src=\"dashboard.js\"></script>",
            "</head>",
            "<body>",
            $"<zaehlwerk-dashboard api=\"api/v1\" heading=\"{title}\" locale=\"{locale}\" sync-url></zaehlwerk-dashboard>",
            $"<noscript>{noscript}</noscript>",
            "</body>",
            "</html>",
            string.Empty,
        ]);
        return string.Join('\n', lines);
    }

    /// <summary><c>dashboard.theme</c> as custom properties; the values were checked at start-up.</summary>
    public static string ThemeCss(IReadOnlyDictionary<string, string> theme) =>
        $"zaehlwerk-dashboard {{\n{string.Join('\n', theme.Select(kv => $"  {kv.Key}: {kv.Value};"))}\n}}\n";

    /// <summary><c>If-None-Match</c> names <paramref name="etag"/> (weak comparison, RFC 9110 13.1.2).</summary>
    private static bool Matches(string? header, string etag)
    {
        if (header is null)
        {
            return false;
        }
        foreach (var token in header.Split(','))
        {
            var t = Js.TrimJs(token);
            if (t.StartsWith("W/", StringComparison.Ordinal))
            {
                t = t[2..];
            }
            if (t == "*" || t == etag)
            {
                return true;
            }
        }
        return false;
    }

    private static HttpResponse ServeAsset(string? ifNoneMatch, Asset file)
    {
        List<KeyValuePair<string, string>> common =
        [
            new("etag", file.ETag),
            new("cache-control", "no-cache"),
            new("x-content-type-options", "nosniff"),
        ];
        if (Matches(ifNoneMatch, file.ETag))
        {
            return new HttpResponse(304, common, []);
        }
        return new HttpResponse(200, [new("content-type", file.Type), .. common], file.Body);
    }

    /// <summary>The bundle, read on the first request for it, or null when the package was built without it.</summary>
    private Asset? ScriptAsset()
    {
        lock (_lock)
        {
            if (_script is null)
            {
                byte[] body;
                try
                {
                    body = _bundle();
                }
                catch (FileNotFoundException)
                {
                    return null;
                }
                _script = Make(body, "text/javascript; charset=utf-8");
            }
            return _script;
        }
    }

    /// <summary>The answer for <paramref name="file"/>; the handler has applied the method and closed rules.</summary>
    public HttpResponse Serve(DashboardFile file, string? ifNoneMatch, string? query)
    {
        switch (file)
        {
            case DashboardFile.Page:
                return new HttpResponse(
                    200,
                    [
                        new("content-type", "text/html; charset=utf-8"),
                        new("cache-control", "no-cache"),
                        new("x-content-type-options", "nosniff"),
                        new("referrer-policy", "no-referrer"),
                        new("content-security-policy", Csp),
                    ],
                    _page);
            case DashboardFile.Script:
                return ScriptAsset() is { } script
                    ? ServeAsset(ifNoneMatch, script)
                    : Json.Make(new JObject { ["error"] = "dashboard_missing" }, 500);
            case DashboardFile.Theme:
                // Only in the paths when a theme is set.
                return ServeAsset(ifNoneMatch, _theme!);
            default:
                // The search is encoded and holds no line break, so it cannot split the header.
                return new HttpResponse(308, [new("location", $"{_prefix}/{HttpText.SearchOf(query)}")], []);
        }
    }
}
