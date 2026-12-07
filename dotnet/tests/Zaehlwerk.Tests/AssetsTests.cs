using System.Text.Json;
using System.Xml.Linq;
using Xunit;
using Zaehlwerk.Internal;

namespace Zaehlwerk.Tests;

public class AssetsTests
{
    [Fact]
    public void VersionMatchesTheProjectFile()
    {
        var project = XDocument.Load(Path.Combine(RepoDir(), "dotnet", "src", "Zaehlwerk", "Zaehlwerk.csproj"));
        var version = project.Descendants("Version").Single().Value;
        Assert.Equal(SdkInfo.Version, version);
    }

    [Fact]
    public void ProfilesAreGeneratedFromTheSpec()
    {
        using var doc = JsonDocument.Parse(Assets.Read("profiles.json"));
        var profiles = doc.RootElement.GetProperty("profiles");
        foreach (var id in new[] { "public-site", "product", "workforce" })
        {
            Assert.True(profiles.TryGetProperty(id, out _), $"profile {id} missing");
        }
    }

    [Theory]
    [InlineData("schema/sqlite/0001_zw_init.sql")]
    [InlineData("schema/postgres/0001_zw_init.sql")]
    [InlineData("zaehlwerk-dashboard.js")]
    public void MigrationsAndDashboardArePresent(string name)
    {
        Assert.NotEmpty(Assets.Read(name));
    }

    [Fact]
    public void AMissingFileNamesTheScript()
    {
        var error = Assert.Throws<FileNotFoundException>(() => Assets.Read("missing.json"));
        Assert.Contains("sdk-assets.sh", error.Message, StringComparison.Ordinal);
    }

    private static string RepoDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "AGENTS.md")))
        {
            dir = dir.Parent;
        }
        return dir?.FullName ?? throw new InvalidOperationException("repository root not found");
    }
}
