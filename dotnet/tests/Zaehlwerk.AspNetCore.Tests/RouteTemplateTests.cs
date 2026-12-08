using Microsoft.AspNetCore.Routing.Patterns;
using Xunit;

namespace Zaehlwerk.AspNetCore.Tests;

public class RouteTemplateTests
{
    [Theory]
    [InlineData("/", "/")]
    [InlineData("", "/")]
    [InlineData("/orders", "/orders")]
    [InlineData("orders/{id}", "/orders/:id")]
    [InlineData("/orders/{id:int}", "/orders/:id")]
    [InlineData("/orders/{id:int:min(1)}", "/orders/:id")]
    [InlineData("/orders/{id?}", "/orders/:id")]
    [InlineData("/orders/{id=5}", "/orders/:id")]
    [InlineData("/orders/{id:regex(^\\d{{3}}$)}/items/{item}", "/orders/:id/items/:item")]
    [InlineData("/files/{*path}", "/files/*")]
    [InlineData("/files/{**path}", "/files/*")]
    [InlineData("/files/{**path:length(3)}", "/files/*")]
    [InlineData("/{*all}", "/*")]
    [InlineData("/export/{name}.{ext}", "/export/:name.:ext")]
    [InlineData("/v{version}/items", "/v:version/items")]
    [InlineData("/odd/{{braces}}", "/odd/{braces}")]
    // As in the Fastify adapter: a literal colon is `::`, a literal `*` stays.
    [InlineData("/a:b", "/a::b")]
    [InlineData("/a:b/{id}", "/a::b/:id")]
    [InlineData("/x*", "/x*")]
    public void APatternBecomesTheSpecsTemplate(string pattern, string expected)
    {
        Assert.Equal(expected, RouteTemplate.Of(RoutePatternFactory.Parse(pattern), null));
    }

    [Fact]
    public void ThePathBaseComesFirst()
    {
        Assert.Equal("/app/orders/:id", RouteTemplate.Of(RoutePatternFactory.Parse("/orders/{id}"), "/app"));
        Assert.Equal("/app", RouteTemplate.Of(RoutePatternFactory.Parse("/"), "/app"));
    }

    [Theory]
    [InlineData("/{*all}")]
    [InlineData("/files/{*path}")]
    public void ACatchAllEndsInTheCoresCatchAllForm(string pattern)
    {
        // The core stores the prefix and `*`, and skips a route that is only a catch-all.
        var template = RouteTemplate.Of(RoutePatternFactory.Parse(pattern), null);
        Assert.Equal(pattern == "/{*all}" ? null : "/files/*", Internal.RequestRules.RecordedRoute(template));
    }
}
