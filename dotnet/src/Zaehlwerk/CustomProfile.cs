using System.Globalization;
using Zaehlwerk.Internal;

namespace Zaehlwerk;

/// <summary>The parts of the visitor rule a custom profile may set.</summary>
public sealed class CustomVisitor
{
    /// <summary>What the visitor hash is made from.</summary>
    public IReadOnlyList<IdentitySource>? Identity { get; set; }

    /// <summary>How long the hash is kept.</summary>
    public HashKept? HashKept { get; set; }
}

/// <summary>The parts of the country rule a custom profile may set.</summary>
public sealed class CustomCountry
{
    /// <summary>Whether the host may look a country up.</summary>
    public bool? Allowed { get; set; }

    /// <summary>Whether it is on by default.</summary>
    public bool? Default { get; set; }
}

/// <summary>The parts of one rollup a custom profile may set.</summary>
public sealed class CustomRollup
{
    /// <summary>Whether the figures are kept.</summary>
    public bool? Enabled { get; set; }

    /// <summary>How long, in months.</summary>
    public int? RetentionMonths { get; set; }
}

/// <summary>The parts of the minimum group size a custom profile may set.</summary>
public sealed class CustomK
{
    /// <summary>The value used when the host sets none.</summary>
    public int? Default { get; set; }

    /// <summary>The least value the host may set.</summary>
    public int? Min { get; set; }
}

/// <summary>The parts of the access log rule a custom profile may set.</summary>
public sealed class CustomAccessLog
{
    /// <summary>Whether it is on by default.</summary>
    public bool? Enabled { get; set; }

    /// <summary>Whether the host may not turn it off.</summary>
    public bool? Required { get; set; }

    /// <summary>Whether it can be exported.</summary>
    public bool? Exportable { get; set; }
}

/// <summary>
/// A profile the host defines (spec "Custom profiles"). A field left
/// <c>null</c> is filled in from the profile named in <see cref="Extends"/>;
/// without <see cref="Extends"/>, every field must be given.
/// </summary>
public sealed class CustomProfile
{
    private static readonly System.Text.RegularExpressions.Regex IdPattern =
        new(@"^[a-z][a-z0-9-]{0,31}\z", System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>Shown in meta, answers and the compliance documents.</summary>
    public required string Id { get; set; }

    /// <summary>Who the profile is meant for, in the operator's words.</summary>
    public required string For { get; set; }

    /// <summary>A built-in profile, or an earlier name of one, that fills in every field not given.</summary>
    public string? Extends { get; set; }

    /// <summary>What is stored on the device: only <c>none</c> is allowed.</summary>
    public string? DeviceStorage { get; set; }

    /// <summary>The visitor rule.</summary>
    public CustomVisitor? Visitor { get; set; }

    /// <summary>Whether the referrer host is recorded.</summary>
    public bool? ReferrerHost { get; set; }

    /// <summary>Whether <c>utm_source</c> is allowed.</summary>
    public bool? UtmSource { get; set; }

    /// <summary>The country rule.</summary>
    public CustomCountry? Country { get; set; }

    /// <summary>The smallest time unit.</summary>
    public TimeResolution? TimeResolution { get; set; }

    /// <summary>How long raw events are kept.</summary>
    public RawRetention? RawRetention { get; set; }

    /// <summary>The hourly figures.</summary>
    public CustomRollup? RollupHour { get; set; }

    /// <summary>The daily figures.</summary>
    public CustomRollup? RollupDay { get; set; }

    /// <summary>The minimum group size.</summary>
    public CustomK? K { get; set; }

    /// <summary>Whether a view may show one person: only <c>false</c> is allowed.</summary>
    public bool? PerPersonViews { get; set; }

    /// <summary>The access log rule.</summary>
    public CustomAccessLog? AccessLog { get; set; }

    /// <summary>Whether the host may declare event names with no person behind them.</summary>
    public bool? EventsWithoutPersonAllowed { get; set; }

    /// <summary>Whether the collector needs a route allow-list.</summary>
    public bool? CollectorRoutesRequired { get; set; }

    /// <summary>What happens to rows below k.</summary>
    public SuppressedRows? SuppressedRows { get; set; }

    internal static bool IsValidId(string id) => IdPattern.IsMatch(id);

    /// <summary>The profile, resolved over the one it extends.</summary>
    /// <param name="Id">The custom profile's id.</param>
    /// <param name="Extends">The name it extends, as written, or null.</param>
    /// <param name="Profile">The profile with every field filled in.</param>
    internal sealed record Resolved(string Id, string? Extends, Profile Profile);

    /// <summary>
    /// Validates the profile under <paramref name="path"/> (the setting,
    /// <c>profile</c>) and resolves it over the profile it extends.
    /// </summary>
    /// <exception cref="ProfileException">A field is missing, wrong or inconsistent.</exception>
    internal Resolved Resolve(ProfileCatalog builtIn, string path = "profile")
    {
        if (!IsValidId(Id))
        {
            throw ProfileParser.Fail($"{path}.id", "lowercase letters, digits and -, at most 32");
        }
        if (builtIn.Names().Contains(Id, StringComparer.Ordinal))
        {
            throw ProfileParser.Fail($"{path}.id", "different from the built-in profiles and their aliases");
        }
        if (For is null || Js.IsBlank(For) || For.Length > 120 || For.Any(char.IsControl))
        {
            throw ProfileParser.Fail($"{path}.for", "one line of text, at most 120 characters");
        }
        if (Extends is not null && !builtIn.TryResolve(Extends, out _))
        {
            throw ProfileParser.Fail($"{path}.extends", "one of " + string.Join(", ", builtIn.Names()));
        }

        var tree = Extends is null ? new JObject() : ProfileParser.ToTree(builtIn.Get(Extends));
        tree["device_storage"] = "none";
        tree["per_person_views"] = false;
        Overlay(tree);
        return new Resolved(Id, Extends, ProfileParser.Parse(tree, path));
    }

    /// <summary>Fills this profile's fields into the tree key by key; lists and values replace.</summary>
    private void Overlay(JObject tree)
    {
        tree["for"] = For;
        Set(tree, "device_storage", DeviceStorage);
        if (Visitor is not null)
        {
            var o = Child(tree, "visitor");
            Set(o, "identity", Visitor.Identity?.Select(i => (object?)Wire.Name(i)).ToList());
            Set(o, "hash_kept", Visitor.HashKept is { } h ? Wire.Name(h) : null);
        }
        Set(tree, "referrer_host", ReferrerHost);
        Set(tree, "utm_source", UtmSource);
        if (Country is not null)
        {
            var o = Child(tree, "country");
            Set(o, "allowed", Country.Allowed);
            Set(o, "default", Country.Default);
        }
        Set(tree, "time_resolution", TimeResolution is { } t ? Wire.Name(t) : null);
        Set(tree, "raw_retention", RawRetention is { } r ? (r.IsDayClose ? "day_close" : (double)r.Days) : null);
        if (RollupHour is not null || RollupDay is not null)
        {
            var rollups = Child(tree, "rollups");
            OverlayRollup(rollups, "hour", RollupHour);
            OverlayRollup(rollups, "day", RollupDay);
        }
        if (K is not null)
        {
            var o = Child(tree, "k");
            Set(o, "default", K.Default is { } d ? (double)d : null);
            Set(o, "min", K.Min is { } m ? (double)m : null);
        }
        Set(tree, "per_person_views", PerPersonViews);
        if (AccessLog is not null)
        {
            var o = Child(tree, "access_log");
            Set(o, "enabled", AccessLog.Enabled);
            Set(o, "required", AccessLog.Required);
            Set(o, "exportable", AccessLog.Exportable);
        }
        if (EventsWithoutPersonAllowed is not null)
        {
            Set(Child(tree, "events_without_person"), "allowed", EventsWithoutPersonAllowed);
        }
        if (CollectorRoutesRequired is not null)
        {
            Set(Child(tree, "collector"), "routes_required", CollectorRoutesRequired);
        }
        if (SuppressedRows is not null)
        {
            Set(Child(tree, "query"), "suppressed_rows", Wire.Name(SuppressedRows.Value));
        }
    }

    private static void OverlayRollup(JObject rollups, string name, CustomRollup? r)
    {
        if (r is null)
        {
            return;
        }
        var o = Child(rollups, name);
        Set(o, "enabled", r.Enabled);
        Set(o, "retention_months", r.RetentionMonths is { } m ? (double)m : null);
    }

    /// <summary>A copy of the nested object under a key (so a built-in profile's tree is never changed), or a new one.</summary>
    private static JObject Child(JObject parent, string key)
    {
        var child = parent[key] is JObject existing ? existing.Copy() : new JObject();
        parent[key] = child;
        return child;
    }

    private static void Set(JObject o, string key, object? value)
    {
        if (value is not null)
        {
            o[key] = value;
        }
    }
}
