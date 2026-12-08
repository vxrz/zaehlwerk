using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using AspRequest = Microsoft.AspNetCore.Http.HttpRequest;
using ZwRequest = Zaehlwerk.HttpRequest;
using ZwResponse = Zaehlwerk.HttpResponse;

namespace Zaehlwerk.AspNetCore;

/// <summary>
/// The ASP.NET Core adapter (decision 0005). It holds no behaviour: it passes requests at or below
/// <see cref="ZaehlwerkService.BasePath"/> to <see cref="ZaehlwerkService.HandleAsync"/>, makes
/// <see cref="ZaehlwerkService.TrackAsync"/> find its request, and after the rest of the pipeline has
/// answered any other request it calls <see cref="ZaehlwerkService.RecordAsync"/>, once the response has completed, with the route
/// template of the endpoint that matched. Add it with <c>app.UseZaehlwerk(zw)</c>.
/// </summary>
public sealed class ZaehlwerkMiddleware
{
    private readonly RequestDelegate _next;
    private readonly ZaehlwerkService _zw;

    /// <summary>Creates the middleware; <c>UseZaehlwerk</c> does this.</summary>
    public ZaehlwerkMiddleware(RequestDelegate next, ZaehlwerkService zw)
    {
        ArgumentNullException.ThrowIfNull(next);
        ArgumentNullException.ThrowIfNull(zw);
        _next = next;
        _zw = zw;
    }

    /// <summary>Serves or records one request.</summary>
    public async Task InvokeAsync(HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        var (path, query) = RawTarget(context.Request);
        if (InMount(path, _zw.BasePath))
        {
            await ServeAsync(context, path, query).ConfigureAwait(false);
            return;
        }

        var headers = HeaderLines(context.Request);
        var address = context.Connection.RemoteIpAddress?.ToString();
        var ambient = new RequestContext { Headers = headers, RemoteAddress = address, Request = context };
        using (_zw.WithRequest(ambient))
        {
            await _next(context).ConfigureAwait(false);
        }
        // Read now: UsePathBase puts the path base back once this middleware returns.
        var view = new RecordRequest
        {
            Method = context.Request.Method,
            Route = RouteTemplate.Of(context),
            Status = context.Response.StatusCode,
            ContentType = context.Response.ContentType,
            Headers = headers,
            RemoteAddress = address,
            Request = context,
        };
        // Recorded after the response has gone out, so analytics never delay it (spec, "Adapters"). The
        // server keeps the HttpContext valid until the callback has finished, which Identify may need.
        context.Response.OnCompleted(() => RecordAsync(view));
    }

    private async Task RecordAsync(RecordRequest view)
    {
        try
        {
            await _zw.RecordAsync(view).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            _zw.Warn(new ZaehlwerkWarning("record_failed", $"Zählwerk: a view could not be recorded: {e.Message}") { Error = e });
        }
    }

    private async Task ServeAsync(HttpContext context, string path, string query)
    {
        var request = context.Request;
        ZwResponse answer;
        try
        {
            answer = await _zw.HandleAsync(
                new ZwRequest
                {
                    Method = request.Method,
                    Path = path,
                    Query = query,
                    Headers = HeaderLines(request),
                    Body = request.Body,
                },
                new HandlerContext { Request = context, RemoteAddress = context.Connection.RemoteIpAddress?.ToString() },
                context.RequestAborted).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            return;
        }
        var response = context.Response;
        response.StatusCode = answer.Status;
        foreach (var (name, value) in answer.Headers)
        {
            response.Headers.Append(name, value);
        }
        if (answer.Body.Length > 0)
        {
            response.ContentLength = answer.Body.Length;
            await response.Body.WriteAsync(answer.Body, context.RequestAborted).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// The request target as the client sent it: path and query, not what the server made of
    /// them (Kestrel unescapes the path and removes dot segments in <c>Request.Path</c>).
    /// Only an origin-form target is used; any other form falls back to the path base and the path.
    /// </summary>
    internal static (string Path, string Query) RawTarget(AspRequest request)
    {
        var raw = request.HttpContext.Features.Get<IHttpRequestFeature>()?.RawTarget;
        if (raw is not null && raw.StartsWith('/'))
        {
            var q = raw.IndexOf('?', StringComparison.Ordinal);
            return q < 0 ? (raw, string.Empty) : (raw[..q], raw[(q + 1)..]);
        }
        return (request.PathBase.ToUriComponent() + request.Path.ToUriComponent(), request.QueryString.Value is { Length: > 0 } s ? s[1..] : string.Empty);
    }

    /// <summary>Whether a path is the base path or below it.</summary>
    internal static bool InMount(string path, string basePath) =>
        basePath == "/" || path == basePath || path.StartsWith(basePath + "/", StringComparison.Ordinal);

    /// <summary>The header lines as name and value pairs, one pair per line sent; a copy, as the request object is reused.</summary>
    private static List<KeyValuePair<string, string>> HeaderLines(AspRequest request)
    {
        var lines = new List<KeyValuePair<string, string>>(request.Headers.Count);
        foreach (var (name, values) in request.Headers)
        {
            foreach (var value in values)
            {
                if (value is not null)
                {
                    lines.Add(new(name, value));
                }
            }
        }
        return lines;
    }
}
