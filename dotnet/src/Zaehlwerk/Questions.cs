using System.Globalization;
using Zaehlwerk.Internal;

namespace Zaehlwerk;

/// <summary>The inclusive UTC dates a question covers, each <c>YYYY-MM-DD</c>.</summary>
/// <param name="From">The first day.</param>
/// <param name="To">The last day.</param>
public sealed record QuestionPeriod(string From, string To);

/// <summary>
/// A question, as every consumer asks it (spec "Query layer and API"). A
/// property left <c>null</c> is not part of the question. Values are checked by
/// <see cref="ZaehlwerkService.AskAsync"/>, which refuses a question the format
/// or the profile does not allow.
/// </summary>
public sealed record Question
{
    /// <summary><c>events</c>, <c>visitors</c> or <c>visitor_days</c>; at least one.</summary>
    public required IReadOnlyList<string> Metrics { get; init; }

    /// <summary>Up to two of <c>kind</c>, <c>name</c>, <c>route</c>, <c>module</c>, <c>referrer_host</c>, <c>country</c>, <c>device</c> and <c>prop.&lt;key&gt;</c>.</summary>
    public IReadOnlyList<string>? Dimensions { get; init; }

    /// <summary>
    /// Pairs of a dimension and a list holding exactly one value; filters pick
    /// cells after suppression. The pairs are a list, not a dictionary, so their
    /// order is the caller's: the question is checked as a JavaScript object
    /// built in this order (integer-like keys first, then the rest as listed;
    /// a repeated dimension keeps its first place and its last value), which
    /// decides the first refusal and the logged shape.
    /// </summary>
    public IReadOnlyList<KeyValuePair<string, IReadOnlyList<string>>>? Filters { get; init; }

    /// <summary>The days the question covers.</summary>
    public required QuestionPeriod Period { get; init; }

    /// <summary><c>hour</c> or <c>day</c>; without it, one row per combination over the whole period.</summary>
    public string? Granularity { get; init; }

    /// <summary>The question as the JSON tree the query layer checks, keys in the order JavaScript callers write them.</summary>
    internal JObject ToTree()
    {
        var o = new JObject { ["metrics"] = Metrics.Select(m => (object?)m).ToList() };
        if (Dimensions is not null)
        {
            o["dimensions"] = Dimensions.Select(d => (object?)d).ToList();
        }
        if (Filters is not null)
        {
            var f = new JObject();
            foreach (var (dim, values) in Filters)
            {
                f[dim] = values?.Select(v => (object?)v).ToList();
            }
            o["filters"] = f;
        }
        o["period"] = Period is null ? null : new JObject { ["from"] = Period.From, ["to"] = Period.To };
        if (Granularity is not null)
        {
            o["granularity"] = Granularity;
        }
        return o;
    }
}

/// <summary>What <see cref="ZaehlwerkService.AskAsync"/> returns: an <see cref="Answer"/> or a <see cref="Refusal"/>.</summary>
public abstract record AskResult
{
    private protected AskResult()
    {
    }

    /// <summary>The result as JSON text, as the TypeScript SDK writes it (<c>JSON.stringify</c>, key order included).</summary>
    public string ToJson() => Js.Stringify(ToTree());

    internal abstract JObject ToTree();
}

/// <summary>A question the query layer does not answer.</summary>
/// <param name="Error"><c>invalid_question</c> (malformed) or <c>not_allowed_by_profile</c> (the format allows it, the profile does not).</param>
/// <param name="Detail">What is wrong, for the person asking.</param>
public sealed record Refusal(string Error, string Detail) : AskResult
{
    internal override JObject ToTree() => new() { ["error"] = Error, ["detail"] = Detail };
}

/// <summary>A cell that is not shown, and why.</summary>
/// <param name="Cell">The cell's dimension values, and <c>bucket</c> when the answer has buckets.</param>
/// <param name="Reason"><c>below_k</c> or <c>complementary</c>.</param>
public sealed record SuppressedCell(IReadOnlyDictionary<string, string> Cell, string Reason);

/// <summary>
/// The answer to a question. Each row holds the dimension values (strings), a
/// <c>bucket</c> (an ISO time) when the question has a granularity, and the
/// metrics (<see cref="long"/>, or <c>null</c> for a suppressed cell), in that order.
/// </summary>
/// <param name="Profile">The built-in profile id, or the custom profile's own id.</param>
/// <param name="SuppressedRows">
/// The profile's rule for rows below k: <c>show</c> or <c>hide</c>. With <c>hide</c>,
/// suppressed rows are left out and <paramref name="Suppressed"/> and
/// <paramref name="Partial"/> are empty: a missing row means "none, or fewer than k", never 0.
/// </param>
/// <param name="K">The smallest group shown.</param>
/// <param name="Rows">The rows, sorted by bucket and then by values in UTF-8 byte order.</param>
/// <param name="Suppressed">The cells not shown.</param>
/// <param name="Partial">Cells whose figures leave out days that were suppressed.</param>
public sealed record Answer(
    string Profile,
    string SuppressedRows,
    int K,
    IReadOnlyList<IReadOnlyDictionary<string, object?>> Rows,
    IReadOnlyList<SuppressedCell> Suppressed,
    IReadOnlyList<IReadOnlyDictionary<string, string>> Partial) : AskResult
{
    internal override JObject ToTree() => new()
    {
        ["profile"] = Profile,
        ["suppressed_rows"] = SuppressedRows,
        ["k"] = (double)K,
        ["rows"] = Rows.Select(r => (object?)Tree(r)).ToList(),
        ["suppressed"] = Suppressed.Select(s => (object?)new JObject { ["cell"] = Tree(s.Cell), ["reason"] = s.Reason }).ToList(),
        ["partial"] = Partial.Select(c => (object?)new JObject { ["cell"] = Tree(c) }).ToList(),
    };

    private static JObject Tree<T>(IReadOnlyDictionary<string, T> values)
    {
        var o = new JObject();
        foreach (var (key, value) in values)
        {
            o[key] = value switch
            {
                long n => (double)n,
                null => null,
                _ => Convert.ToString(value, CultureInfo.InvariantCulture),
            };
        }
        return o;
    }
}

/// <summary>What the access log records for each question: its shape, never its answer.</summary>
/// <param name="At">Milliseconds since the epoch.</param>
/// <param name="App">The application.</param>
/// <param name="Actor">Who asked.</param>
/// <param name="Action"><c>stats</c> for a question, <c>access_log</c> for a read of the log.</param>
/// <param name="Question">The question's shape as JSON text, as asked (<c>null</c> when it is not JSON).</param>
/// <param name="Outcome"><c>answered</c> or the refusal code.</param>
public sealed record AccessEntry(long At, string App, string Actor, string Action, string Question, string Outcome);
