using System.Data.Common;
using System.Globalization;
using Microsoft.Data.Sqlite;
using Npgsql;

namespace Zaehlwerk.Tests;

/// <summary>
/// A scratch database for one test: SQLite in memory, or PostgreSQL in a schema
/// of its own when <c>ZW_TEST_PG_URL</c> is set (a <c>postgres://</c> URL).
/// </summary>
internal sealed class TestDb : IAsyncDisposable
{
    private readonly string? _schema;
    private readonly NpgsqlConnection? _control;

    private TestDb(DbConnection connection, SqlDialect dialect, string? schema, NpgsqlConnection? control)
    {
        Connection = connection;
        Dialect = dialect;
        _schema = schema;
        _control = control;
    }

    public DbConnection Connection { get; }

    public SqlDialect Dialect { get; }

    public DatabaseOptions Options => new() { Connection = Connection, Dialect = Dialect };

    /// <summary>The backends to run on: SQLite always, PostgreSQL when its URL is set.</summary>
    public static IEnumerable<string> Backends =>
        PgUrl is null ? ["sqlite"] : ["sqlite", "postgres"];

    public static IEnumerable<object[]> BackendData => Backends.Select(b => new object[] { b });

    public static string? PgUrl => Environment.GetEnvironmentVariable("ZW_TEST_PG_URL") is { Length: > 0 } url ? url : null;

    /// <summary>Converts a <c>postgres://user:pass@host:port/db</c> URL to an Npgsql connection string.</summary>
    public static string ConnectionString(string url, string? searchPath = null)
    {
        var uri = new Uri(url);
        var userInfo = uri.UserInfo.Split(':', 2);
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.IsDefaultPort ? 5432 : uri.Port,
            Username = Uri.UnescapeDataString(userInfo[0]),
            Database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')),
        };
        if (userInfo.Length > 1)
        {
            builder.Password = Uri.UnescapeDataString(userInfo[1]);
        }
        if (searchPath is not null)
        {
            builder.SearchPath = searchPath;
        }
        return builder.ConnectionString;
    }

    public static async Task<TestDb> OpenAsync(string backend)
    {
        if (backend == "sqlite")
        {
            var sqlite = new SqliteConnection("Data Source=:memory:");
            await sqlite.OpenAsync();
            return new TestDb(sqlite, SqlDialect.Sqlite, null, null);
        }
        var url = PgUrl ?? throw new InvalidOperationException("ZW_TEST_PG_URL is not set");
        // One schema per database: other tests share the server, and their
        // tables must not appear in a scan.
        var schema = $"zwscn_{Guid.NewGuid():N}"[..18];
        var control = new NpgsqlConnection(ConnectionString(url));
        await control.OpenAsync();
        await using (var create = control.CreateCommand())
        {
            create.CommandText = $"CREATE SCHEMA {schema}";
            await create.ExecuteNonQueryAsync();
        }
        var pg = new NpgsqlConnection(ConnectionString(url, schema));
        await pg.OpenAsync();
        return new TestDb(pg, SqlDialect.Postgres, schema, control);
    }

    /// <summary>Runs a query with no parameters and returns the rows by column name.</summary>
    public async Task<List<Dictionary<string, object?>>> AllAsync(string sql)
    {
        await using var command = Connection.CreateCommand();
        command.CommandText = sql;
        await using var reader = await command.ExecuteReaderAsync();
        var rows = new List<Dictionary<string, object?>>();
        while (await reader.ReadAsync())
        {
            var row = new Dictionary<string, object?>(StringComparer.Ordinal);
            for (var i = 0; i < reader.FieldCount; i++)
            {
                row[reader.GetName(i)] = reader.IsDBNull(i) ? null : reader.GetValue(i);
            }
            rows.Add(row);
        }
        return rows;
    }

    public async Task ExecAsync(string sql)
    {
        await using var command = Connection.CreateCommand();
        command.CommandText = sql;
        await command.ExecuteNonQueryAsync();
    }

    /// <summary>Every table of the database (PostgreSQL: of the schema).</summary>
    public async Task<List<string>> TablesAsync()
    {
        var sql = Dialect == SqlDialect.Sqlite
            ? "SELECT name FROM sqlite_master WHERE type = 'table'"
            : "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()";
        return [.. (await AllAsync(sql)).Select(r => Convert.ToString(r["name"], CultureInfo.InvariantCulture)!)];
    }

    public async ValueTask DisposeAsync()
    {
        await Connection.DisposeAsync();
        if (_control is not null)
        {
            await using var drop = _control.CreateCommand();
            drop.CommandText = $"DROP SCHEMA IF EXISTS {_schema} CASCADE";
            await drop.ExecuteNonQueryAsync();
            await _control.DisposeAsync();
        }
    }
}
