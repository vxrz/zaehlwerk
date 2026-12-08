namespace Zaehlwerk.Internal.Query;

/// <summary>A cell of one bucket: the values of its members, its distinct visitors (null when not known) and its events.</summary>
internal class Cell(IReadOnlyList<string> values, long? visitors, long events)
{
    public IReadOnlyList<string> Values { get; } = values;

    public long? Visitors { get; } = visitors;

    public long Events { get; set; } = events;
}

/// <summary>Why a cell is not shown.</summary>
internal static class Reasons
{
    public const string BelowK = "below_k";
    public const string Complementary = "complementary";
}

/// <summary>Day-cell suppression (port of <c>query/suppress.ts</c>, spec "Day-cells").</summary>
internal static class Suppression
{
    /// <summary>Compares value lists member by member in UTF-8 byte order; a prefix sorts first.</summary>
    public static int CompareMembers(IReadOnlyList<string> a, IReadOnlyList<string> b)
    {
        var n = Math.Min(a.Count, b.Count);
        for (var i = 0; i < n; i++)
        {
            var c = DayCloseJob.CompareBytes(a[i], b[i]);
            if (c != 0)
            {
                return c;
            }
        }
        return a.Count.CompareTo(b.Count);
    }

    private static bool Smaller(Cell a, Cell b)
    {
        var va = a.Visitors ?? 0;
        var vb = b.Visitors ?? 0;
        if (va != vb)
        {
            return va < vb;
        }
        if (a.Events != b.Events)
        {
            return a.Events < b.Events;
        }
        return CompareMembers(a.Values, b.Values) < 0;
    }

    /// <summary>
    /// All cells together and, with two or more members, every line along one
    /// member: the cells that share the values of all the others, in the order
    /// their first cell appears.
    /// </summary>
    private static List<List<int>> Lines(IReadOnlyList<Cell> cells)
    {
        var result = new List<List<int>> { Enumerable.Range(0, cells.Count).ToList() };
        var width = cells.Count > 0 ? cells[0].Values.Count : 0;
        if (width < 2)
        {
            return result;
        }
        for (var d = 0; d < width; d++)
        {
            var byRest = new OrderedDictionary<string, List<int>>(StringComparer.Ordinal);
            for (var i = 0; i < cells.Count; i++)
            {
                var key = string.Join('\0', cells[i].Values.Where((_, j) => j != d));
                if (!byRest.TryGetValue(key, out var line))
                {
                    byRest[key] = line = [];
                }
                line.Add(i);
            }
            result.AddRange(byRest.Values);
        }
        return result;
    }

    /// <summary>
    /// Suppresses the cells of one bucket: cells with fewer than k visitors
    /// (unless <paramref name="initial"/> already decides them), then, in every
    /// line holding exactly one suppressed cell, the smallest other cell, until
    /// no such line is left. <paramref name="extra"/> adds lines of cell indexes
    /// (module lines). <paramref name="exempt"/> holds the cells with no person
    /// behind them: never below k, and picked as the other cell only when a line
    /// has no other one. Returns the reason per suppressed cell index.
    /// </summary>
    public static Dictionary<int, string> Suppress(
        IReadOnlyList<Cell> cells,
        int k,
        IReadOnlyDictionary<int, string>? initial = null,
        IReadOnlyList<IReadOnlyList<int>>? extra = null,
        IReadOnlySet<int>? exempt = null)
    {
        exempt ??= new HashSet<int>();
        var hidden = initial is null ? new Dictionary<int, string>() : new Dictionary<int, string>(initial);
        if (initial is null && k > 1)
        {
            for (var i = 0; i < cells.Count; i++)
            {
                if (!exempt.Contains(i) && (cells[i].Visitors ?? 0) < k)
                {
                    hidden[i] = Reasons.BelowK;
                }
            }
        }
        if (hidden.Count == 0)
        {
            return hidden;
        }
        // A cell with a person behind it goes first; then the smallest.
        bool Before(int i, int j)
        {
            if (exempt.Contains(i) != exempt.Contains(j))
            {
                return exempt.Contains(j);
            }
            return Smaller(cells[i], cells[j]);
        }
        var all = new List<IReadOnlyList<int>>(Lines(cells));
        if (extra is not null)
        {
            all.AddRange(extra);
        }
        for (var changed = true; changed;)
        {
            changed = false;
            foreach (var line in all)
            {
                if (line.Count < 2 || line.Count(hidden.ContainsKey) != 1)
                {
                    continue;
                }
                int? pick = null;
                foreach (var i in line)
                {
                    if (hidden.ContainsKey(i) || i < 0 || i >= cells.Count)
                    {
                        continue;
                    }
                    if (pick is null || Before(i, pick.Value))
                    {
                        pick = i;
                    }
                }
                if (pick is not null)
                {
                    hidden[pick.Value] = Reasons.Complementary;
                    changed = true;
                }
            }
        }
        return hidden;
    }
}
