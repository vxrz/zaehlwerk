namespace Zaehlwerk;

/// <summary>The base of every exception the SDK throws on purpose.</summary>
public class ZaehlwerkException : Exception
{
    /// <summary>Creates the exception with a message.</summary>
    public ZaehlwerkException(string message)
        : base(message)
    {
    }

    /// <summary>Creates the exception with a message and the exception behind it.</summary>
    public ZaehlwerkException(string message, Exception innerException)
        : base(message, innerException)
    {
    }
}

/// <summary>
/// Start-up refused: <see cref="Setting"/> names the offending setting by
/// the spec's camelCase name, for example <c>collector.routes</c> or
/// <c>retention.rawDays</c>, or the profile field for a bad custom profile
/// (<c>profile.k.min</c>).
/// </summary>
public sealed class ZaehlwerkConfigException : ZaehlwerkException
{
    /// <summary>Creates the exception for a setting and what is wrong with it.</summary>
    public ZaehlwerkConfigException(string setting, string detail)
        : base($"zaehlwerk: invalid configuration: {setting}: {detail}")
    {
        Setting = setting;
    }

    /// <summary>The offending setting.</summary>
    public string Setting { get; }
}

/// <summary>
/// A profile field that is missing, of the wrong type or inconsistent
/// (spec "Custom profiles", decision 0009), raised while reading
/// <c>profiles.json</c>.
/// </summary>
public sealed class ProfileException : ZaehlwerkException
{
    /// <summary>Creates the exception for a field path and what it must be.</summary>
    public ProfileException(string path, string expected)
        : base($"profiles: {path} must be {expected}")
    {
        Path = path;
        Expected = expected;
    }

    /// <summary>The field, for example <c>profiles.product.k.default</c>.</summary>
    public string Path { get; }

    /// <summary>What the field must be, for example <c>a non-negative integer</c>.</summary>
    public string Expected { get; }
}

/// <summary>The store refused: a bad table prefix or migration name. <see cref="Code"/> is <c>invalid_prefix</c> or <c>invalid_migration</c>.</summary>
public sealed class ZaehlwerkStoreException : ZaehlwerkException
{
    /// <summary>Creates the exception for a code and a message.</summary>
    public ZaehlwerkStoreException(string code, string message)
        : base(message)
    {
        Code = code;
    }

    /// <summary>What went wrong, as a stable word.</summary>
    public string Code { get; }
}
