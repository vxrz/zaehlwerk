using System.Globalization;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

public class StoreTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static IEnumerable<object[]> Backends => TestDb.BackendData;

    [Theory]
    [InlineData("SELECT ?, ?", SqlDialect.Postgres, "SELECT $1, $2")]
    [InlineData("SELECT ?, ?", SqlDialect.Sqlite, "SELECT @p1, @p2")]
    [InlineData("SELECT '?', ?", SqlDialect.Postgres, "SELECT '?', $1")]
    [InlineData("SELECT 'it''s ?', ?", SqlDialect.Postgres, "SELECT 'it''s ?', $1")]
    [InlineData("SELECT \"a?\" FROM t WHERE x = ?", SqlDialect.Postgres, "SELECT \"a?\" FROM t WHERE x = $1")]
    [InlineData("SELECT 1 -- why? \n WHERE x = ?", SqlDialect.Postgres, "SELECT 1 -- why? \n WHERE x = $1")]
    [InlineData("SELECT /* is it? */ ?", SqlDialect.Sqlite, "SELECT /* is it? */ @p1")]
    [InlineData("SELECT $$ a ? $$, ?", SqlDialect.Postgres, "SELECT $$ a ? $$, $1")]
    [InlineData("SELECT $tag$ a ? $tag$, ?", SqlDialect.Postgres, "SELECT $tag$ a ? $tag$, $1")]
    [InlineData("SELECT 'unterminated ?", SqlDialect.Postgres, "SELECT 'unterminated ?")]
    [InlineData("SELECT /* unterminated ?", SqlDialect.Postgres, "SELECT /* unterminated ?")]
    public void PlaceholdersAreRewrittenOutsideLiteralsAndComments(string sql, SqlDialect dialect, string expected) =>
        Assert.Equal(expected, SqlText.Rewrite(sql, dialect));

    [Fact]
    public void StatementsSplitAtALineEndSemicolonAndDropCommentOnlyChunks()
    {
        var parts = Store.SplitStatements("-- header\n\nCREATE TABLE a (x INT);\n-- only a comment;\n\nINSERT INTO a VALUES (1);\n");
        Assert.Equal(["-- header\n\nCREATE TABLE a (x INT)", "INSERT INTO a VALUES (1)"], parts);
    }

    [Theory]
    [InlineData("zw_")]
    [InlineData("a")]
    [InlineData("0123456789abcdef")]
    public void ValidPrefixesPass(string prefix) => Assert.Equal(prefix, Store.ValidatePrefix(prefix));

    [Theory]
    [InlineData("")]
    [InlineData("Zw_")]
    [InlineData("zw-")]
    [InlineData("zw_x; DROP TABLE y")]
    [InlineData("0123456789abcdefg")]
    [InlineData("zw_\n")]
    public void BadPrefixesAreRefused(string prefix) =>
        Assert.Equal("invalid_prefix", Assert.Throws<ZaehlwerkStoreException>(() => Store.ValidatePrefix(prefix)).Code);

    [Fact]
    public void MigrationsComeFromTheEmbeddedSchemaInNameOrder()
    {
        foreach (var dialect in new[] { SqlDialect.Sqlite, SqlDialect.Postgres })
        {
            Assert.Equal(["0001_zw_init", "0002_zw_access_log_outcome"], Store.LoadMigrations(dialect).Select(m => m.Name));
        }
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task MigrateCreatesTheSchemaOnceUnderThePrefix(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var store = new Store(new SqlExecutor(db.Connection, db.Dialect), "zx_");
        Assert.Equal(["0001_zw_init", "0002_zw_access_log_outcome"], await store.MigrateAsync(Ct));
        Assert.Empty(await store.MigrateAsync(Ct));
        var tables = await db.TablesAsync();
        foreach (var t in new[] { "events", "salt", "rollup_hour", "rollup_day", "access_log", "meta" })
        {
            Assert.Contains($"zx_{t}", tables);
        }
        Assert.All(tables.Where(t => !t.StartsWith("sqlite_", StringComparison.Ordinal)), t => Assert.StartsWith("zx_", t, StringComparison.Ordinal));
        var meta = (await db.AllAsync("SELECT name FROM zx_meta")).Select(r => (string)r["name"]!).Order(StringComparer.Ordinal);
        Assert.Equal(["migration/0001_zw_init", "migration/0002_zw_access_log_outcome"], meta);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task InsertEventStoresTheRowWithIntegerMilliseconds(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var store = new Store(new SqlExecutor(db.Connection, db.Dialect));
        await store.MigrateAsync(Ct);
        await store.InsertEventAsync(new EventRow(1_796_083_200_000, "steward", "event", "report.exported", "{\"format\":\"pdf\"}", "ab", null, "DE", "mobile"), Ct);
        await store.InsertEventAsync(new EventRow(1_796_086_800_000, "steward", "view", "/x", null, null, null, null, "desktop"), Ct);
        var rows = await db.AllAsync("SELECT * FROM zw_events ORDER BY id");
        Assert.Equal(2, rows.Count);
        Assert.Equal(1_796_083_200_000L, Convert.ToInt64(rows[0]["ts"], CultureInfo.InvariantCulture));
        Assert.Equal("{\"format\":\"pdf\"}", rows[0]["props"]);
        Assert.Equal("DE", rows[0]["country"]);
        Assert.Null(rows[1]["props"]);
        Assert.Null(rows[1]["visitor"]);
        Assert.Equal("desktop", rows[1]["device"]);
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task SaltsAreStableForADayAndGoneAfterDayClose(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var store = new Store(new SqlExecutor(db.Connection, db.Dialect), now: () => 1_796_083_200_000);
        await store.MigrateAsync(Ct);

        var first = await store.SaltForAsync("2026-12-01", Ct);
        Assert.NotNull(first);
        Assert.Equal(32, first.Length);
        Assert.Equal(first, await store.SaltForAsync("2026-12-01", Ct));
        Assert.NotEqual(first, await store.SaltForAsync("2026-12-02", Ct));

        var salts = await db.AllAsync("SELECT day, created_at FROM zw_salt ORDER BY day");
        Assert.Equal(["2026-12-01", "2026-12-02"], salts.Select(r => (string)r["day"]!));
        Assert.Equal(1_796_083_200_000L, Convert.ToInt64(salts[0]["created_at"], CultureInfo.InvariantCulture));

        // Day close of 2026-12-01 deletes its salt and records the day: it cannot come back.
        await db.ExecAsync("DELETE FROM zw_salt WHERE day = '2026-12-01'");
        await db.ExecAsync("UPDATE zw_meta SET value = '2026-12-01' WHERE name = 'job/day_close/last'");
        Assert.Null(await store.SaltForAsync("2026-12-01", Ct));
        Assert.Null(await store.SaltForAsync("2026-11-30", Ct));
        Assert.NotNull(await store.SaltForAsync("2026-12-02", Ct));
        Assert.NotNull(await store.SaltForAsync("2026-12-03", Ct));
        Assert.Empty(await db.AllAsync("SELECT day FROM zw_salt WHERE day <= '2026-12-01'"));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task ConcurrentSaltRequestsAgree(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var store = new Store(new SqlExecutor(db.Connection, db.Dialect));
        await store.MigrateAsync(Ct);
        var salts = await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => store.SaltForAsync("2026-12-01", Ct)));
        Assert.All(salts, s => Assert.Equal(salts[0], s));
        Assert.Single(await db.AllAsync("SELECT day FROM zw_salt"));
    }

    [Theory]
    [MemberData(nameof(Backends))]
    public async Task AFailedTransactionRollsBack(string backend)
    {
        await using var db = await TestDb.OpenAsync(backend);
        var sql = new SqlExecutor(db.Connection, db.Dialect);
        await sql.RunAsync("CREATE TABLE zt_a (x TEXT NOT NULL)", null, Ct);
        await Assert.ThrowsAnyAsync<Exception>(() => sql.TxAsync(
            async tx =>
            {
                await tx.RunAsync("INSERT INTO zt_a (x) VALUES (?)", ["kept?"], Ct);
                await tx.RunAsync("INSERT INTO zt_a (x) VALUES (?)", [null], Ct);
            },
            Ct));
        Assert.Empty(await db.AllAsync("SELECT x FROM zt_a"));
        await sql.RunAsync("INSERT INTO zt_a (x) VALUES (?)", ["it's ?"], Ct);
        Assert.Equal("it's ?", (await db.AllAsync("SELECT x FROM zt_a")).Single()["x"]);
    }
}
