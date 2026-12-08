using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

public class JsTests
{
    [Theory]
    [InlineData(0.0, "0")]
    [InlineData(1.0, "1")]
    [InlineData(-12.0, "-12")]
    [InlineData(0.5, "0.5")]
    [InlineData(123.456, "123.456")]
    [InlineData(0.000001, "0.000001")]
    [InlineData(0.0000001, "1e-7")]
    [InlineData(1.5e-7, "1.5e-7")]
    [InlineData(1e21, "1e+21")]
    [InlineData(1.2345e25, "1.2345e+25")]
    [InlineData(1e20, "100000000000000000000")]
    [InlineData(123456789012345680000.0, "123456789012345680000")]
    [InlineData(0.1 + 0.2, "0.30000000000000004")]
    [InlineData(9007199254740993.0, "9007199254740992")]
    [InlineData(5e-324, "5e-324")]
    [InlineData(1.7976931348623157e308, "1.7976931348623157e+308")]
    public void NumbersAreWrittenAsJavaScriptDoes(double value, string expected) =>
        Assert.Equal(expected, Js.Stringify(value));

    [Fact]
    public void NonFiniteNumbersAreNull()
    {
        Assert.Equal("null", Js.Stringify(double.NaN));
        Assert.Equal("null", Js.Stringify(double.PositiveInfinity));
    }

    [Fact]
    public void StringsAreEscapedAsJsonStringifyDoes()
    {
        Assert.Equal("\"a\\\"b\\\\c\\n\\r\\t\\b\\f\"", Js.Stringify("a\"b\\c\n\r\t\b\f"));
        Assert.Equal("\"\\u0000\\u001f\u007f\"", Js.Stringify("\0\u001f\u007f"));
        // Not escaped: < > & ' / non-ASCII, U+2028, and a surrogate pair.
        var text = "<>&'/ä€" + char.ConvertFromUtf32(0x2028) + "\U0001F600";
        Assert.Equal($"\"{text}\"", Js.Stringify(text));
        // A lone surrogate is escaped in lower case.
        Assert.Equal("\"\\udc00\\ud800x\"", Js.Stringify("\uDC00\uD800x"));
    }

    [Fact]
    public void ObjectsKeepInsertionOrderExceptArrayIndicesComeFirst()
    {
        var o = new JObject { ["b"] = 1, ["10"] = 2, ["a"] = 3, ["9"] = 4, ["01"] = 5, ["4294967295"] = 6 };
        Assert.Equal("{\"9\":4,\"10\":2,\"b\":1,\"a\":3,\"01\":5,\"4294967295\":6}", Js.Stringify(o));
    }

    [Fact]
    public void CanonicalJsonSortsKeysByUtf16AtEveryLevel()
    {
        var inner = new JObject { ["Ａ"] = true, ["\U0001F600"] = false, ["b"] = null };
        var o = new JObject { ["z"] = new List<object?> { inner, 1, "x" }, ["10"] = 1, ["9"] = 2 };
        Assert.Equal(
            "{\"10\":1,\"9\":2,\"z\":[{\"b\":null,\"\U0001F600\":false,\"Ａ\":true},1,\"x\"]}",
            Js.CanonicalJson(o));
    }

    [Fact]
    public void ParsedJsonRoundTrips()
    {
        const string text = "{\"b\":[1,2.5,\"ä<\"],\"a\":{\"x\":null,\"y\":true},\"1e3\":1e3}";
        Assert.Equal("{\"b\":[1,2.5,\"ä<\"],\"a\":{\"x\":null,\"y\":true},\"1e3\":1000}", Js.Stringify(JsonTree.Parse(text)));
    }

    [Fact]
    public void BlankFollowsJavaScriptTrim()
    {
        Assert.True(Js.IsBlank(" \t\n\uFEFF\u00a0" + char.ConvertFromUtf32(0x2028)));
        Assert.False(Js.IsBlank("\u0085"));
        Assert.False(Js.IsBlank(" a "));
    }
}
