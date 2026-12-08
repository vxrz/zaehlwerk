using System.Data.Common;

namespace Zaehlwerk;

/// <summary>The SQL dialect of the host's database, which picks the schema and the form of placeholders.</summary>
public enum SqlDialect
{
    /// <summary>SQLite 3.35 or newer.</summary>
    Sqlite,

    /// <summary>PostgreSQL 12 or newer.</summary>
    Postgres,
}

/// <summary>
/// The host's database, as any ADO.NET provider opens it. The SDK needs no
/// package for it: <c>Microsoft.Data.Sqlite</c> and <c>Npgsql</c> both work.
/// </summary>
public sealed class DatabaseOptions
{
    /// <summary>
    /// The connection Zählwerk uses. The SDK opens it if it is closed, runs one
    /// statement or transaction at a time on it, and never closes or disposes
    /// it: the host owns it. Give Zählwerk its own connection, as a connection
    /// holds one transaction at a time.
    /// </summary>
    public required DbConnection Connection { get; init; }

    /// <summary>
    /// The dialect. If not set it follows the provider: a connection type from
    /// <c>Npgsql</c> is PostgreSQL, one from <c>Sqlite</c> is SQLite; any other
    /// provider needs the dialect set.
    /// </summary>
    public SqlDialect? Dialect { get; init; }
}
