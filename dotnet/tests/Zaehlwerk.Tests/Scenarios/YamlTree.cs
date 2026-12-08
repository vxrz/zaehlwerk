using System.Globalization;
using System.Text.RegularExpressions;
using YamlDotNet.Core;
using YamlDotNet.RepresentationModel;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests.Scenarios;

/// <summary>
/// Reads a scenario file into the tree the SDK's JSON writer knows: objects as
/// <see cref="JObject"/>, lists, strings, doubles, booleans and null. The files
/// are restricted to what JSON can express (spec/scenarios/README.md), so
/// plain scalars follow the YAML core schema and quoted ones stay strings.
/// </summary>
internal static partial class YamlTree
{
    public static JObject Load(string text)
    {
        var stream = new YamlStream();
        stream.Load(new StringReader(text));
        if (stream.Documents.Count != 1)
        {
            throw new InvalidDataException("a scenario file holds exactly one document");
        }
        return Convert(stream.Documents[0].RootNode) as JObject
            ?? throw new InvalidDataException("a scenario file is an object");
    }

    private static object? Convert(YamlNode node)
    {
        if (!node.Anchor.IsEmpty || !node.Tag.IsEmpty)
        {
            throw new InvalidDataException("anchors, aliases and tags are not allowed in scenario files");
        }
        switch (node)
        {
            case YamlMappingNode map:
                var o = new JObject();
                foreach (var (key, value) in map.Children)
                {
                    var name = ((YamlScalarNode)key).Value ?? string.Empty;
                    if (o.Has(name))
                    {
                        throw new InvalidDataException($"duplicate key {name}");
                    }
                    o[name] = Convert(value);
                }
                return o;
            case YamlSequenceNode seq:
                return seq.Children.Select(Convert).ToList();
            case YamlScalarNode scalar:
                return Scalar(scalar);
            default:
                throw new InvalidDataException("unsupported YAML node");
        }
    }

    private static object? Scalar(YamlScalarNode node)
    {
        var v = node.Value ?? string.Empty;
        if (node.Style != ScalarStyle.Plain)
        {
            return v;
        }
        if (v is "" or "~" or "null" or "Null" or "NULL")
        {
            return null;
        }
        if (v is "true" or "True" or "TRUE")
        {
            return true;
        }
        if (v is "false" or "False" or "FALSE")
        {
            return false;
        }
        return NumberPattern().IsMatch(v) ? double.Parse(v, CultureInfo.InvariantCulture) : v;
    }

    [GeneratedRegex(@"^[-+]?(\d+)(\.\d+)?([eE][-+]?\d+)?\z")]
    private static partial Regex NumberPattern();
}
