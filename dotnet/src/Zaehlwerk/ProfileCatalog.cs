using System.Text.Json;
using Zaehlwerk.Internal;

namespace Zaehlwerk;

/// <summary>
/// The validated profiles document: the built-in profiles in the order of
/// the file, and the earlier names that stand for them (decision 0011).
/// </summary>
public sealed class ProfileCatalog
{
    private static readonly Lazy<ProfileCatalog> Shipped = new(
        () => Parse(System.Text.Encoding.UTF8.GetString(Assets.Read("profiles.json"))));

    private readonly Dictionary<string, Profile> _byId;

    private ProfileCatalog(List<string> ids, Dictionary<string, Profile> byId, SortedDictionary<string, string> aliases)
    {
        Ids = ids;
        _byId = byId;
        Aliases = aliases;
    }

    /// <summary>The ids of the built-in profiles, in the order of the file.</summary>
    public IReadOnlyList<string> Ids { get; }

    /// <summary>The earlier names, each mapped to the built-in id it stands for.</summary>
    public IReadOnlyDictionary<string, string> Aliases { get; }

    /// <summary>
    /// The profiles that ship inside the package, generated from
    /// <c>spec/profiles.yaml</c> (decision 0010). Read once and shared.
    /// </summary>
    /// <exception cref="ProfileException">The shipped file is invalid.</exception>
    public static ProfileCatalog Load() => Shipped.Value;

    /// <summary>
    /// Validates the JSON of <c>profiles.json</c>. The built-in ids are the
    /// keys under <c>profiles</c>; an optional top-level <c>aliases</c> object
    /// maps an earlier name to one of them.
    /// </summary>
    /// <exception cref="ProfileException">A field is missing, wrong or inconsistent.</exception>
    public static ProfileCatalog Parse(string json)
    {
        ArgumentNullException.ThrowIfNull(json);
        object? tree;
        try
        {
            tree = JsonTree.Parse(json);
        }
        catch (JsonException e)
        {
            throw ProfileParser.Fail("document", $"valid JSON ({e.Message})");
        }
        var document = ProfileParser.Obj(tree, "document");
        var profiles = ProfileParser.Obj(document["profiles"], "profiles");
        if (profiles.Keys.Count == 0)
        {
            throw ProfileParser.Fail("profiles", "a mapping with at least one profile");
        }
        var ids = new List<string>();
        var byId = new Dictionary<string, Profile>(StringComparer.Ordinal);
        foreach (var id in profiles.Keys)
        {
            ids.Add(id);
            byId[id] = ProfileParser.Parse(profiles[id], $"profiles.{id}");
        }
        var aliases = new SortedDictionary<string, string>(StringComparer.Ordinal);
        if (document.Has("aliases"))
        {
            var given = ProfileParser.Obj(document["aliases"], "aliases");
            foreach (var name in given.Keys.Order(StringComparer.Ordinal))
            {
                var path = $"aliases.{name}";
                var target = ProfileParser.Str(given[name], path);
                if (!CustomProfile.IsValidId(name))
                {
                    throw ProfileParser.Fail(path, "a name of lowercase letters, digits and -, at most 32");
                }
                if (byId.ContainsKey(name))
                {
                    throw ProfileParser.Fail(path, "different from the built-in profiles");
                }
                if (!byId.ContainsKey(target))
                {
                    throw ProfileParser.Fail(path, "one of " + string.Join(", ", ids));
                }
                aliases[name] = target;
            }
        }
        return new ProfileCatalog(ids, byId, aliases);
    }

    /// <summary>Returns the built-in id behind a name: an id stands for itself, an earlier name for its target.</summary>
    public bool TryResolve(string name, out string id)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (_byId.ContainsKey(name))
        {
            id = name;
            return true;
        }
        return Aliases.TryGetValue(name, out id!);
    }

    /// <summary>Returns the built-in profile a name (an id or an earlier name) stands for.</summary>
    /// <exception cref="KeyNotFoundException">The name is neither.</exception>
    public Profile Get(string name) =>
        TryResolve(name, out var id)
            ? _byId[id]
            : throw new KeyNotFoundException($"zaehlwerk: unknown profile '{name}'");

    /// <summary>The ids followed by the earlier names, as messages list them.</summary>
    internal List<string> Names() => [.. Ids, .. Aliases.Keys];
}
