using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;

namespace Zaehlwerk.AspNetCore;

/// <summary>Reads the route template of the endpoint that answered, as the spec writes it.</summary>
internal static class RouteTemplate
{
    /// <summary>
    /// The template of the matched route endpoint with the path base in front, such as
    /// <c>/orders/:id</c>, or null when no route matched. The pattern is read as below.
    /// </summary>
    public static string? Of(HttpContext context)
    {
        if (context.GetEndpoint() is not RouteEndpoint endpoint)
        {
            return null;
        }
        return Of(endpoint.RoutePattern, context.Request.PathBase.Value);
    }

    /// <summary>
    /// A parameter becomes <c>:name</c> and a catch-all parameter <c>*</c>; constraints, defaults
    /// and optional marks are dropped, and a literal is the pattern's own text (<c>{{</c> is
    /// <c>{</c>, a colon is <c>::</c>). It is built from the parsed pattern, the same one that <c>RawText</c> was parsed to.
    /// The request's own path is never read.
    /// </summary>
    public static string Of(RoutePattern pattern, string? pathBase)
    {
        var sb = new StringBuilder(pathBase);
        foreach (var segment in pattern.PathSegments)
        {
            sb.Append('/');
            foreach (var part in segment.Parts)
            {
                switch (part)
                {
                    case RoutePatternLiteralPart literal:
                        // A literal colon is written `::`, as in the Fastify adapter; `*` stays, as there.
                        sb.Append(literal.Content.Replace(":", "::", StringComparison.Ordinal));
                        break;
                    case RoutePatternParameterPart { IsCatchAll: true }:
                        sb.Append('*');
                        break;
                    case RoutePatternParameterPart parameter:
                        sb.Append(':').Append(parameter.Name);
                        break;
                    case RoutePatternSeparatorPart separator:
                        sb.Append(separator.Content);
                        break;
                }
            }
        }
        return sb.Length == 0 ? "/" : sb.ToString();
    }
}
