package zaehlwerk

// suppressCell is one cell of a bucket for the k check.
type suppressCell struct {
	// values of the grouped members, in member order.
	values []string
	// visitors is nil when not known (hour cells).
	visitors *int64
	events   int64
}

func (c *suppressCell) visitorCount() int64 {
	if c.visitors == nil {
		return 0
	}
	return *c.visitors
}

// compareMembers compares value lists member by member in byte order; a
// prefix sorts first.
func compareMembers(a, b []string) int {
	n := len(a)
	if len(b) < n {
		n = len(b)
	}
	for i := 0; i < n; i++ {
		if c := compareBytes(a[i], b[i]); c != 0 {
			return c
		}
	}
	return len(a) - len(b)
}

func smallerCell(a, b *suppressCell) bool {
	va, vb := a.visitorCount(), b.visitorCount()
	if va != vb {
		return va < vb
	}
	if a.events != b.events {
		return a.events < b.events
	}
	return compareMembers(a.values, b.values) < 0
}

// groupInOrder groups indexes by key, the groups in order of first
// appearance (as a JavaScript Map keeps them).
type groupInOrder struct {
	order  []string
	groups map[string][]int
}

func newGroups() *groupInOrder { return &groupInOrder{groups: map[string][]int{}} }

func (g *groupInOrder) add(key string, i int) {
	if _, ok := g.groups[key]; !ok {
		g.order = append(g.order, key)
	}
	g.groups[key] = append(g.groups[key], i)
}

func (g *groupInOrder) lists() [][]int {
	out := make([][]int, 0, len(g.order))
	for _, k := range g.order {
		out = append(out, g.groups[k])
	}
	return out
}

// cellLines are all cells together and, with two or more members, every
// line along one member: the cells that share the values of all others.
func cellLines(cells []*suppressCell) [][]int {
	all := make([]int, len(cells))
	for i := range cells {
		all[i] = i
	}
	out := [][]int{all}
	width := 0
	if len(cells) > 0 {
		width = len(cells[0].values)
	}
	if width < 2 {
		return out
	}
	for d := 0; d < width; d++ {
		g := newGroups()
		for i, c := range cells {
			rest := make([]string, 0, width-1)
			for j, v := range c.values {
				if j != d {
					rest = append(rest, v)
				}
			}
			g.add(joinNUL(rest), i)
		}
		out = append(out, g.lists()...)
	}
	return out
}

// suppressBucket suppresses the cells of one bucket (spec "Day-cells"):
// cells with fewer than k visitors (unless initial already decides them),
// then, in every line holding exactly one suppressed cell, the smallest
// other cell, until no such line is left. extra adds lines (module
// lines). exempt holds the cells with no person behind them: never below
// k, and picked as the other cell only when a line has no other one.
// It returns the reason per suppressed cell index.
func suppressBucket(cells []*suppressCell, k int, initial map[int]string, extra [][]int, exempt map[int]bool) map[int]string {
	hidden := map[int]string{}
	for i, r := range initial {
		hidden[i] = r
	}
	if initial == nil && k > 1 {
		for i, c := range cells {
			if !exempt[i] && c.visitorCount() < int64(k) {
				hidden[i] = "below_k"
			}
		}
	}
	if len(hidden) == 0 {
		return hidden
	}
	// A cell with a person behind it goes first; then the smallest.
	before := func(i, j int) bool {
		if exempt[i] != exempt[j] {
			return exempt[j]
		}
		return smallerCell(cells[i], cells[j])
	}
	all := append(cellLines(cells), extra...)
	for changed := true; changed; {
		changed = false
		for _, line := range all {
			if len(line) < 2 {
				continue
			}
			n := 0
			for _, i := range line {
				if _, h := hidden[i]; h {
					n++
				}
			}
			if n != 1 {
				continue
			}
			pick := -1
			for _, i := range line {
				if _, h := hidden[i]; h || i >= len(cells) {
					continue
				}
				if pick < 0 || before(i, pick) {
					pick = i
				}
			}
			if pick >= 0 {
				hidden[pick] = "complementary"
				changed = true
			}
		}
	}
	return hidden
}
