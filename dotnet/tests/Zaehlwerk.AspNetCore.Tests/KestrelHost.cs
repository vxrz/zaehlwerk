using System.Net;
using Microsoft.AspNetCore.Hosting;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Zaehlwerk.AspNetCore.Tests;

/// <summary>An answer read off the socket.</summary>
internal sealed record Raw(int Status, IReadOnlyList<KeyValuePair<string, string>> Headers, string Body)
{
    public string? Header(string name) =>
        Headers.Where(h => string.Equals(h.Key, name, StringComparison.OrdinalIgnoreCase)).Select(h => h.Value).FirstOrDefault();
}

/// <summary>
/// A real Kestrel server on a loopback port, and a client that writes the request target byte for byte,
/// so a test sees what the server does with <c>//</c>, <c>..</c> and <c>%2F</c> (HttpClient would rewrite them).
/// </summary>
internal sealed class KestrelHost : IAsyncDisposable
{
    private readonly WebApplication _app;

    private KestrelHost(WebApplication app, int port)
    {
        _app = app;
        Port = port;
    }

    public int Port { get; }

    public IServiceProvider Services => _app.Services;

    public static async Task<KestrelHost> StartAsync(Action<WebApplicationBuilder> services, Action<WebApplication> pipeline)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        services(builder);
        var app = builder.Build();
        pipeline(app);
        await app.StartAsync();
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        return new KestrelHost(app, new Uri(address).Port);
    }

    /// <summary>Sends one request with the target as given and reads the answer to the end.</summary>
    public async Task<Raw> SendAsync(string method, string target, IEnumerable<string>? headers = null, string? body = null)
    {
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, Port);
        var stream = client.GetStream();
        var text = new StringBuilder($"{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{Port}\r\nConnection: close\r\n");
        foreach (var header in headers ?? [])
        {
            text.Append(header).Append("\r\n");
        }
        if (body is not null)
        {
            text.Append("Content-Length: ").Append(Encoding.UTF8.GetByteCount(body)).Append("\r\n");
        }
        text.Append("\r\n").Append(body);
        await stream.WriteAsync(Encoding.UTF8.GetBytes(text.ToString()));
        // Read until the answer is complete by its Content-Length (or the chunked end, or EOF): the server
        // may keep the connection open while work after the response, such as recording, still runs.
        var buffer = new List<byte>();
        var chunk = new byte[8192];
        while (!Complete(buffer))
        {
            var n = await stream.ReadAsync(chunk);
            if (n == 0)
            {
                break;
            }
            buffer.AddRange(chunk.AsSpan(0, n).ToArray());
        }
        return Parse([.. buffer]);
    }

    private static bool Complete(List<byte> buffer)
    {
        var text = Encoding.UTF8.GetString([.. buffer]);
        var split = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
        if (split < 0)
        {
            return false;
        }
        var head = text[..split];
        var bodyBytes = buffer.Count - Encoding.UTF8.GetByteCount(head) - 4;
        var m = System.Text.RegularExpressions.Regex.Match(head, @"(?im)^content-length: (\d+)");
        if (m.Success)
        {
            return bodyBytes >= int.Parse(m.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
        }
        if (head.Contains("transfer-encoding: chunked", StringComparison.OrdinalIgnoreCase))
        {
            return text.EndsWith("0\r\n\r\n", StringComparison.Ordinal);
        }
        // 204, 304, 308 and the like carry no body.
        return !head.StartsWith("HTTP/1.1 200", StringComparison.Ordinal);
    }

    public Task<Raw> GetAsync(string target, params string[] headers) => SendAsync("GET", target, headers);

    private static Raw Parse(byte[] bytes)
    {
        var all = Encoding.UTF8.GetString(bytes);
        var split = all.IndexOf("\r\n\r\n", StringComparison.Ordinal);
        var head = all[..split].Split("\r\n");
        var body = all[(split + 4)..];
        var status = int.Parse(head[0].Split(' ')[1], System.Globalization.CultureInfo.InvariantCulture);
        var headers = head.Skip(1).Select(l => l.Split(": ", 2)).Select(p => new KeyValuePair<string, string>(p[0], p[1])).ToList();
        if (headers.Any(h => h.Key.Equals("transfer-encoding", StringComparison.OrdinalIgnoreCase) && h.Value == "chunked"))
        {
            var sb = new StringBuilder();
            var rest = body;
            while (true)
            {
                var eol = rest.IndexOf("\r\n", StringComparison.Ordinal);
                var size = Convert.ToInt32(rest[..eol], 16);
                if (size == 0)
                {
                    break;
                }
                sb.Append(rest.AsSpan(eol + 2, size));
                rest = rest[(eol + 2 + size + 2)..];
            }
            body = sb.ToString();
        }
        return new Raw(status, headers, body);
    }

    /// <summary>Graceful stop: waits for the requests in flight, including what runs after their response.</summary>
    public Task StopAsync() => _app.StopAsync();

    public async ValueTask DisposeAsync() => await _app.DisposeAsync();
}
