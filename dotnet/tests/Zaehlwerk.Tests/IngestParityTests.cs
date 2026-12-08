using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

// The expected values in this file were computed by running the TypeScript
// SDK's own functions (ts/packages/zaehlwerk/src/ingest and core/request.ts)
// on the same inputs with Node.js 24, so the two SDKs write the same rows.
public class IngestParityTests
{
    private sealed class FixedSalt : ISaltSource
    {
        public Task<byte[]?> SaltForAsync(string day, CancellationToken ct = default) =>
            Task.FromResult<byte[]?>([.. Enumerable.Range(0, 32).Select(i => (byte)i)]);
    }

    private static readonly IdentitySource[] UserId = [IdentitySource.UserId];
    private static readonly IdentitySource[] IpUa = [IdentitySource.IpUa];
    private static readonly IdentitySource[] Both = [IdentitySource.UserId, IdentitySource.IpUa];

    [Fact]
    public async Task VisitorHashIsTheSpecLayout()
    {
        var salts = new FixedSalt();
        Assert.Equal("87324eae4dcf02c80eb6ce482ebf6b60", await VisitorHash.ComputeAsync(UserId, "u-anna-3c1f", null, null, "steward", 1796116500000, salts, TestContext.Current.CancellationToken));
        Assert.Equal("44eb7108d1eadc93dce77012aadb16f2", await VisitorHash.ComputeAsync(IpUa, null, "203.0.113.7", "Mozilla/5.0 (X11; Linux x86_64)", "steward", 1796116500000, salts, TestContext.Current.CancellationToken));
        Assert.Equal("38a38d1d23e967a7f30b354951d4cda9", await VisitorHash.ComputeAsync(IpUa, null, "2001:db8::1", string.Empty, "app-ü", 1798761599999, salts, TestContext.Current.CancellationToken));
        Assert.Equal("22444822962f5d09315380cb3b3c34ed", await VisitorHash.ComputeAsync(Both, "üñí-ユーザー", "198.51.100.9", "UA", "a", 1767225600000, salts, TestContext.Current.CancellationToken));
        Assert.Equal("42d298ea315f27c497532c0d05975f1f", await VisitorHash.ComputeAsync(Both, null, "198.51.100.9", "UA", "a", 0, salts, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task NoAllowedIdentityGivesNoHash()
    {
        Assert.Null(await VisitorHash.ComputeAsync(UserId, null, "198.51.100.9", "UA", "a", 0, new FixedSalt(), TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData("iPad", "tablet")]
    [InlineData("Mozilla/5.0 (Linux; Android 13; Pixel) Mobile", "mobile")]
    [InlineData("Android tablet", "tablet")]
    [InlineData("iPhone", "mobile")]
    [InlineData("Windows Phone 10", "mobile")]
    [InlineData("KINDLE", "tablet")]
    [InlineData("x", "desktop")]
    public void DeviceClass(string userAgent, string expected) => Assert.Equal(expected, Ingestor.ClassifyDevice(userAgent).ToString().ToLowerInvariant());

    [Theory]
    [InlineData("/a/*", "/a/*")]
    [InlineData("/*", null)]
    [InlineData("*", null)]
    [InlineData("/a/:path(*)", "/a/*")]
    [InlineData("/a/{*splat}", "/a/*")]
    [InlineData("/a/[...slug]", "/a/*")]
    [InlineData("/a/[[...slug]]", "/a/*")]
    [InlineData("/a/:id", "/a/:id")]
    [InlineData("/a/*x", "/a/*")]
    [InlineData("/a/:p*", "/a/*")]
    [InlineData("/a/*\n", "/a/*\n")]
    public void RouteTemplate(string route, string? expected) => Assert.Equal(expected, RequestRules.RecordedRoute(route));

    [Theory]
    [InlineData("Googlebot/2.1", true)]
    [InlineData("Mozilla/5.0", false)]
    [InlineData("curl/8.0", true)]
    [InlineData("Mozilla bot", true)]
    [InlineData("robotics", false)]
    [InlineData("PREVIEW", true)]
    [InlineData("Go-http-client/1.1", true)]
    [InlineData("Uptime-Kuma", true)]
    public void BotUserAgent(string userAgent, bool expected) => Assert.Equal(expected, RequestRules.IsBot(userAgent));

    [Theory]
    [InlineData("https://Example.org/a?b#c", "example.org")]
    [InlineData("http://example.com:8080/", "example.com")]
    [InlineData("http://127.1/", "127.0.0.1")]
    [InlineData("http://0x7f.0.0.1/", "127.0.0.1")]
    [InlineData("http://0x7f000001", "127.0.0.1")]
    [InlineData("http://2130706433/", "127.0.0.1")]
    [InlineData("http://%65x.com/", "ex.com")]
    [InlineData("http://ex.com:65536/", null)]
    [InlineData("http://ex.com:65535/", "ex.com")]
    [InlineData("http://ＥＸ.com/", "ex.com")]
    [InlineData("http://bücher.example/", "xn--bcher-kva.example")]
    [InlineData("http://xn--bcher-kva.example/", "xn--bcher-kva.example")]
    [InlineData("http://example.com./", "example.com.")]
    [InlineData("http://[::1]/", "[::1]")]
    [InlineData("http://[2001:DB8:0:0:0:0:0:1]/", "[2001:db8::1]")]
    [InlineData("http://[::ffff:1.2.3.4]/", "[::ffff:102:304]")]
    [InlineData("mailto:a@b.c", null)]
    [InlineData("/relative", null)]
    [InlineData("", null)]
    [InlineData("ftp://user:pw@Host.Example/x", "host.example")]
    [InlineData("HTTP://A.B/", "a.b")]
    [InlineData("http://a..b/", "a..b")]
    [InlineData("http://1.2.3.4.5/", null)]
    [InlineData("http://256.1.1.1/", null)]
    [InlineData("http://a b/", null)]
    [InlineData("http://ex.com:abc/", null)]
    [InlineData("file:///etc", null)]
    [InlineData("file://host/x", "host")]
    [InlineData("foo://Host.Example/x", "host.example")]
    [InlineData("foo://%41b/", "%41b")]
    [InlineData("foo:/x", null)]
    [InlineData("http:\\\\ex.com\\a", "ex.com")]
    [InlineData("  https://ex.com/ ", "ex.com")]
    [InlineData("http://ex.com%2e/", "ex.com.")]
    [InlineData("http://1.2.3/", "1.2.0.3")]
    [InlineData("http://0/", "0.0.0.0")]
    [InlineData("http://09/", null)]
    [InlineData("http://ex.com:/", "ex.com")]
    [InlineData("http://:80/", null)]
    [InlineData("http://user@/", null)]
    [InlineData("http://example。com/", "example.com")]
    [InlineData("http://a%2525b/", null)]
    [InlineData("http://[::]/", "[::]")]
    [InlineData("http://[1:0:0:2:0:0:0:3]/", "[1:0:0:2::3]")]
    [InlineData("http://ß.de/", "xn--zca.de")]
    [InlineData("https://ex.com\t/\n", "ex.com")]
    [InlineData("http://-a.com/", "-a.com")]
    [InlineData("http://a_b.com/", "a_b.com")]
    [InlineData("http://[zz]/", null)]
    [InlineData("http://ex.com:0080/", "ex.com")]
    [InlineData("http:example.com/x", "example.com")]
    public void ReferrerHostIsTheWhatwgHostname(string referrer, string? expected) => Assert.Equal(expected, Ingestor.ReferrerHost(referrer));

    [Fact]
    public void ReferrerHostOfNothingIsNull() => Assert.Null(Ingestor.ReferrerHost(null));

    private static Dictionary<string, object?> Props(params (string Key, object? Value)[] items) =>
        items.ToDictionary(i => i.Key, i => i.Value, StringComparer.Ordinal);

    [Fact]
    public void PropsKeepAllowListedKeysOnly()
    {
        Assert.Equal("{\"format\":\"pdf\"}", Ingestor.FilterProps(Props(("format", "pdf"), ("z", "x")), ["format"]));
    }

    [Fact]
    public void PropsFollowJavaScriptKeyOrderAndNumberForms()
    {
        var props = Props(
            ("b", true), ("a", 1.5), ("2", "two"), ("1", "one"), ("big", 1e21), ("small", 1e-7), ("neg", -0.0),
            ("s", new string('x', 64)), ("t", new string('x', 65)), ("n", double.NaN));
        var allowed = new[] { "b", "a", "2", "1", "big", "small", "neg", "s", "t", "n" };
        Assert.Equal(
            "{\"1\":\"one\",\"2\":\"two\",\"b\":true,\"a\":1.5,\"big\":1e+21,\"small\":1e-7,\"neg\":0,\"s\":\"" + new string('x', 64) + "\"}",
            Ingestor.FilterProps(props, allowed));
    }

    [Fact]
    public void PropsEscapeAsJsonStringify()
    {
        Assert.Equal("{\"q\":\"é\\\"\\n\\\\<>&\u2028\"}", Ingestor.FilterProps(Props(("q", "é\"\n\\<>&\u2028")), ["q"]));
    }

    [Fact]
    public void PropsDropTheProtoKeyAsTypeScriptDoes()
    {
        // TypeScript: assigning to __proto__ on a plain object sets nothing.
        Assert.Equal("{\"k\":1}", Ingestor.FilterProps(Props(("__proto__", "x"), ("k", 1)), ["__proto__", "k"]));
        Assert.Null(Ingestor.FilterProps(Props(("__proto__", "x")), ["__proto__"]));
    }

    [Theory]
    [InlineData("de", "DE")]
    [InlineData("De", "DE")]
    [InlineData("ß", "SS")]
    [InlineData("ßa", null)]
    [InlineData("d", null)]
    [InlineData("DEU", null)]
    [InlineData("1a", null)]
    public void CountryIsTwoUpperCaseLetters(string code, string? expected)
    {
        // The sharp s upper-cases to SS in JavaScript, so a one-character code is two letters there.
        Assert.Equal(expected, Ingestor.NormalizeCountry(code));
    }

    [Theory]
    [InlineData("1.1.1.1, 2.2.2.2", "3.3.3.3", 1, "2.2.2.2")]
    [InlineData("1.1.1.1, 2.2.2.2", "3.3.3.3", 2, "1.1.1.1")]
    [InlineData("1.1.1.1", "3.3.3.3", 3, "3.3.3.3")]
    [InlineData("  [2001:DB8::1]:443 , 5.5.5.5:99", "::ffff:9.9.9.9", 1, "5.5.5.5")]
    [InlineData("bogus, 7.7.7.7", "8.8.8.8", 1, "7.7.7.7")]
    [InlineData(null, "::ffff:9.9.9.9", 1, "9.9.9.9")]
    [InlineData("01.1.1.1, 2.2.2.2", "3.3.3.3", 1, "2.2.2.2")]
    public void ClientAddressBehindHops(string? forwarded, string remote, int hops, string expected) =>
        Assert.Equal(expected, RequestRules.ClientIp(forwarded, remote, TrustProxyOptions.FromHops(hops)));

    [Fact]
    public void ClientAddressBehindProxyList() =>
        Assert.Equal("1.1.1.1", RequestRules.ClientIp("1.1.1.1, 10.0.0.1", "10.0.0.2", TrustProxyOptions.FromAddresses(["10.0.0.1", "10.0.0.2"])));

    [Fact]
    public void ClientAddressWithoutTrustIgnoresTheHeader() =>
        Assert.Equal("3.3.3.3", RequestRules.ClientIp("1.1.1.1", "3.3.3.3", null));

    [Fact]
    public void RepeatedHeaderLinesAreJoinedInOrder()
    {
        // A client-controlled first line must not win over the proxy's line.
        var headers = new List<KeyValuePair<string, string>>
        {
            new("X-Forwarded-For", "6.6.6.6"),
            new("x-forwarded-for", "1.1.1.1, 2.2.2.2"),
        };
        var joined = RequestRules.Header(headers, "X-FORWARDED-FOR");
        Assert.Equal("6.6.6.6, 1.1.1.1, 2.2.2.2", joined);
        Assert.Equal("2.2.2.2", RequestRules.ClientIp(joined, "3.3.3.3", TrustProxyOptions.FromHops(1)));
        Assert.Equal("1.1.1.1", RequestRules.ClientIp(joined, "3.3.3.3", TrustProxyOptions.FromHops(2)));
        Assert.Null(RequestRules.Header(headers, "user-agent"));
    }
}
