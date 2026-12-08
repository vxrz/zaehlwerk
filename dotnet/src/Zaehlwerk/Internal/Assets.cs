using System.Reflection;

namespace Zaehlwerk.Internal;

/// <summary>
/// The files generated from <c>spec/</c> and the dashboard (decision 0010):
/// <c>profiles.json</c>, the SQL migrations per dialect and the dashboard
/// bundle. <c>scripts/sdk-assets.sh</c> writes them into <c>_assets/</c>,
/// and the build embeds them. They are not committed.
/// </summary>
internal static class Assets
{
    /// <summary>
    /// Returns a generated file by its path inside <c>_assets/</c>, such as
    /// <c>profiles.json</c> or <c>schema/sqlite/0001_zw_init.sql</c>.
    /// </summary>
    /// <exception cref="FileNotFoundException">The file was not generated.</exception>
    public static byte[] Read(string name)
    {
        using var stream = typeof(Assets).Assembly.GetManifestResourceStream(name)
            ?? throw new FileNotFoundException(
                $"zaehlwerk: generated file '{name}' is missing; run scripts/sdk-assets.sh",
                name);
        using var buffer = new MemoryStream();
        stream.CopyTo(buffer);
        return buffer.ToArray();
    }

    /// <summary>The names of the generated files that start with <paramref name="prefix"/> and end with <paramref name="suffix"/>.</summary>
    public static IEnumerable<string> List(string prefix, string suffix) =>
        typeof(Assets).Assembly.GetManifestResourceNames()
            .Where(n => n.StartsWith(prefix, StringComparison.Ordinal) && n.EndsWith(suffix, StringComparison.Ordinal));
}
