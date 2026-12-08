using System.Data;
using System.Data.Common;
using System.Globalization;
using System.Text;

namespace Zaehlwerk.Internal;

/// <summary>One row of a result, by column name.</summary>
internal sealed class SqlRow(Dictionary<string, object?> values)
{
    public object? this[string column] => values[column];

    public IReadOnlyDictionary<string, object?> Values => values;
}

/// <summary>
/// Statements over one ADO.NET connection. The SQL uses <c>?</c> placeholders;
/// they are rewritten to the dialect's form (<c>$1</c> for PostgreSQL, a named
/// parameter for SQLite). One statement or transaction runs at a time.
/// </summary>
internal sealed class SqlExecutor(DbConnection connection, SqlDialect dialect) : IDisposable
{
    private readonly SemaphoreSlim _gate = new(1, 1);

    public SqlDialect Dialect { get; } = dialect;

    /// <summary>Releases the lock; the host's connection stays open.</summary>
    public void Dispose() => _gate.Dispose();

    public async Task<int> RunAsync(string sql, IReadOnlyList<object?>? args = null, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            return await new SqlSession(connection, Dialect, null).RunAsync(sql, args, ct).ConfigureAwait(false);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<SqlRow?> GetAsync(string sql, IReadOnlyList<object?>? args = null, CancellationToken ct = default) =>
        (await AllAsync(sql, args, ct).ConfigureAwait(false)).FirstOrDefault();

    public async Task<List<SqlRow>> AllAsync(string sql, IReadOnlyList<object?>? args = null, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            return await new SqlSession(connection, Dialect, null).AllAsync(sql, args, ct).ConfigureAwait(false);
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <summary>Runs <paramref name="work"/> in one transaction and commits it; an exception rolls it back.</summary>
    public async Task TxAsync(Func<SqlSession, Task> work, CancellationToken ct = default)
    {
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            await SqlSession.EnsureOpenAsync(connection, ct).ConfigureAwait(false);
            var tx = await connection.BeginTransactionAsync(ct).ConfigureAwait(false);
            await using (tx.ConfigureAwait(false))
            {
                try
                {
                    await work(new SqlSession(connection, Dialect, tx)).ConfigureAwait(false);
                    await tx.CommitAsync(ct).ConfigureAwait(false);
                }
                catch
                {
                    await tx.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
                    throw;
                }
            }
        }
        finally
        {
            _gate.Release();
        }
    }
}

/// <summary>The statements of one transaction, or of one autocommit call.</summary>
internal sealed class SqlSession(DbConnection connection, SqlDialect dialect, DbTransaction? transaction)
{
    public static async Task EnsureOpenAsync(DbConnection connection, CancellationToken ct)
    {
        if (connection.State != ConnectionState.Open)
        {
            await connection.OpenAsync(ct).ConfigureAwait(false);
        }
    }

    private async Task<DbCommand> PrepareAsync(string sql, IReadOnlyList<object?>? args, CancellationToken ct)
    {
        await EnsureOpenAsync(connection, ct).ConfigureAwait(false);
        var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = SqlText.Rewrite(sql, dialect);
        for (var i = 0; i < (args?.Count ?? 0); i++)
        {
            var p = command.CreateParameter();
            if (dialect == SqlDialect.Sqlite)
            {
                p.ParameterName = $"@p{(i + 1).ToString(CultureInfo.InvariantCulture)}";
            }
            p.Value = args![i] ?? DBNull.Value;
            command.Parameters.Add(p);
        }
        return command;
    }

    public async Task<int> RunAsync(string sql, IReadOnlyList<object?>? args = null, CancellationToken ct = default)
    {
        var command = await PrepareAsync(sql, args, ct).ConfigureAwait(false);
        await using (command.ConfigureAwait(false))
        {
            return await command.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }
    }

    public async Task<List<SqlRow>> AllAsync(string sql, IReadOnlyList<object?>? args = null, CancellationToken ct = default)
    {
        var command = await PrepareAsync(sql, args, ct).ConfigureAwait(false);
        await using (command.ConfigureAwait(false))
        {
            var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
            await using (reader.ConfigureAwait(false))
            {
                var rows = new List<SqlRow>();
                while (await reader.ReadAsync(ct).ConfigureAwait(false))
                {
                    var values = new Dictionary<string, object?>(StringComparer.Ordinal);
                    for (var i = 0; i < reader.FieldCount; i++)
                    {
                        values[reader.GetName(i)] = reader.IsDBNull(i) ? null : reader.GetValue(i);
                    }
                    rows.Add(new SqlRow(values));
                }
                return rows;
            }
        }
    }

    public async Task<SqlRow?> GetAsync(string sql, IReadOnlyList<object?>? args = null, CancellationToken ct = default) =>
        (await AllAsync(sql, args, ct).ConfigureAwait(false)).FirstOrDefault();
}

/// <summary>SQL text helpers.</summary>
internal static class SqlText
{
    /// <summary>
    /// Rewrites each <c>?</c> placeholder to the dialect's form. A <c>?</c> inside
    /// a quoted literal or identifier, a comment or a PostgreSQL dollar-quoted
    /// string is not a placeholder and stays.
    /// Not handled: SQLite <c>[ident]</c> and backtick quoting, PostgreSQL
    /// <c>E''</c> strings (a backslash escape of a quote) and nested block
    /// comments. The SDK's own SQL uses none of them.
    /// </summary>
    public static string Rewrite(string sql, SqlDialect dialect)
    {
        var sb = new StringBuilder(sql.Length + 8);
        var n = 0;
        var i = 0;
        while (i < sql.Length)
        {
            var c = sql[i];
            switch (c)
            {
                case '\'':
                case '"':
                    i = CopyQuoted(sql, i, c, sb);
                    break;
                case '-' when i + 1 < sql.Length && sql[i + 1] == '-':
                    i = CopyUntil(sql, i, "\n", sb, includeEnd: false);
                    break;
                case '/' when i + 1 < sql.Length && sql[i + 1] == '*':
                    i = CopyUntil(sql, i + 2, "*/", sb, includeEnd: true, copyFrom: i);
                    break;
                case '$' when dialect == SqlDialect.Postgres && DollarTag(sql, i) is { } tag:
                    i = CopyUntil(sql, i + tag.Length, tag, sb, includeEnd: true, copyFrom: i);
                    break;
                case '?':
                    n++;
                    sb.Append(dialect == SqlDialect.Postgres ? "$" : "@p").Append(n.ToString(CultureInfo.InvariantCulture));
                    i++;
                    break;
                default:
                    sb.Append(c);
                    i++;
                    break;
            }
        }
        return sb.ToString();
    }

    private static int CopyQuoted(string sql, int start, char quote, StringBuilder sb)
    {
        sb.Append(quote);
        var i = start + 1;
        while (i < sql.Length)
        {
            sb.Append(sql[i]);
            if (sql[i] == quote)
            {
                if (i + 1 < sql.Length && sql[i + 1] == quote)
                {
                    sb.Append(quote);
                    i += 2;
                    continue;
                }
                return i + 1;
            }
            i++;
        }
        return i;
    }

    private static int CopyUntil(string sql, int from, string end, StringBuilder sb, bool includeEnd, int copyFrom = -1)
    {
        var start = copyFrom < 0 ? from : copyFrom;
        var at = sql.IndexOf(end, from, StringComparison.Ordinal);
        if (at < 0)
        {
            sb.Append(sql, start, sql.Length - start);
            return sql.Length;
        }
        var stop = includeEnd ? at + end.Length : at;
        sb.Append(sql, start, stop - start);
        return stop;
    }

    /// <summary>The dollar-quote tag at <paramref name="i"/> (<c>$$</c> or <c>$name$</c>), or null.</summary>
    private static string? DollarTag(string sql, int i)
    {
        var j = i + 1;
        while (j < sql.Length && (char.IsAsciiLetter(sql[j]) || sql[j] == '_' || (j > i + 1 && char.IsAsciiDigit(sql[j]))))
        {
            j++;
        }
        return j < sql.Length && sql[j] == '$' ? sql[i..(j + 1)] : null;
    }
}
