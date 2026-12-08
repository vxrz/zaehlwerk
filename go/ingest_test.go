package zaehlwerk

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

// The expected values below were computed with the TypeScript SDK
// (ingest/hash.ts, props.ts, referrer.ts, device.ts and time.ts) from the
// same inputs, so both SDKs write the same rows.

type fixedSalt struct{ closed bool }

func (f fixedSalt) SaltFor(context.Context, string) ([]byte, error) {
	if f.closed {
		return nil, nil
	}
	s := make([]byte, 32)
	for i := range s {
		s[i] = byte(i)
	}
	return s, nil
}

var refAt = time.Date(2026, 12, 1, 9, 15, 30, 123_000_000, time.UTC).UnixMilli()

func TestVisitorHashMatchesTypeScript(t *testing.T) {
	both := []string{"user_id", "ip_ua"}
	cases := []struct {
		name  string
		order []string
		id    Identity
		app   string
		want  string
	}{
		{"user id first", both, Identity{UserID: "u-anna-3c1f", IP: "203.0.113.7", UserAgent: "UA"}, "steward", "87324eae4dcf02c80eb6ce482ebf6b60"},
		{"ip and user agent", both, Identity{IP: "203.0.113.7", UserAgent: "Mozilla/5.0 (X11; Linux x86_64)"}, "steward", "44eb7108d1eadc93dce77012aadb16f2"},
		{"no user agent, non-ASCII app", []string{"ip_ua"}, Identity{IP: "2001:db8::1"}, "ä", "52310bfd31c0d909aa4086cdf9181f68"},
	}
	for _, c := range cases {
		got, err := VisitorHash(context.Background(), c.order, c.id, c.app, refAt, fixedSalt{})
		if err != nil || got == nil || *got != c.want {
			t.Errorf("%s: got %v, %v; want %s", c.name, got, err, c.want)
		}
	}
}

func TestVisitorHashWithoutAllowedSource(t *testing.T) {
	got, err := VisitorHash(context.Background(), []string{"user_id"}, Identity{IP: "203.0.113.7"}, "a", refAt, fixedSalt{})
	if got != nil || err != nil {
		t.Fatalf("got %v, %v; want nil, nil", got, err)
	}
}

func TestVisitorHashClosedDayAndBadSalt(t *testing.T) {
	id := Identity{UserID: "u"}
	_, err := VisitorHash(context.Background(), []string{"user_id"}, id, "a", refAt, fixedSalt{closed: true})
	var dc *DayClosedError
	if !errors.As(err, &dc) || dc.Day != "2026-12-01" {
		t.Fatalf("got %v; want a closed 2026-12-01", err)
	}
	// A closed day matters only when a hash is needed.
	if got, err := VisitorHash(context.Background(), []string{"user_id"}, Identity{}, "a", refAt, fixedSalt{closed: true}); got != nil || err != nil {
		t.Fatalf("no identity: got %v, %v", got, err)
	}
	if _, err := VisitorHash(context.Background(), []string{"user_id"}, id, "a", refAt, shortSalt{}); err == nil {
		t.Fatal("a 31-byte salt must be refused")
	}
}

type shortSalt struct{}

func (shortSalt) SaltFor(context.Context, string) ([]byte, error) { return make([]byte, 31), nil }

func TestFilterPropsMatchesTypeScript(t *testing.T) {
	got := FilterProps(map[string]any{
		"b": 1.5, "a": `x"é`, "c": true, "d": 1e21, "e": 1e-7,
		"f": strings.Repeat("z", 65),
		"g": -0.0, "h": int64(123456789012),
	}, []string{"a", "b", "c", "d", "e", "f", "g", "h", "zz"})
	want := `{"a":"x\"é","b":1.5,"c":true,"d":1e+21,"e":1e-7,"g":0,"h":123456789012}`
	if got != want {
		t.Fatalf("got %s; want %s", got, want)
	}
}

func TestFilterPropsDropsProtoKeyAsTypeScriptDoes(t *testing.T) {
	// out['__proto__'] = value changes nothing on a plain object, so
	// TypeScript never stores the key, and nothing else is left over.
	if got := FilterProps(map[string]any{"__proto__": "x", "a": "y"}, []string{"__proto__", "a"}); got != `{"a":"y"}` {
		t.Errorf("got %s", got)
	}
	if got := FilterProps(map[string]any{"__proto__": "x"}, []string{"__proto__"}); got != "" {
		t.Errorf("only __proto__: got %q", got)
	}
}

func TestFilterPropsDropsWhatIsNotAllowed(t *testing.T) {
	if got := FilterProps(map[string]any{"x": 1}, nil); got != "" {
		t.Errorf("no allow-list: got %q", got)
	}
	if got := FilterProps(map[string]any{"x": []string{"a"}, "y": nil}, []string{"x", "y"}); got != "" {
		t.Errorf("wrong types: got %q", got)
	}
	if got := FilterProps(nil, []string{"x"}); got != "" {
		t.Errorf("no props: got %q", got)
	}
}

func TestJSNumber(t *testing.T) {
	for in, want := range map[float64]string{
		0: "0", 1: "1", -2.5: "-2.5", 100: "100", 1e21: "1e+21", 1e20: "100000000000000000000",
		1e-6: "0.000001", 1e-7: "1e-7", 1.5e-7: "1.5e-7", 123456.789: "123456.789", 0.1: "0.1",
	} {
		if got := jsNumber(in); got != want {
			t.Errorf("jsNumber(%v) = %s; want %s", in, got, want)
		}
	}
}

func TestReferrerHostMatchesTypeScript(t *testing.T) {
	str := func(s string) *string { return &s }
	cases := []struct {
		in   string
		want *string
	}{
		{"https://Example.ORG:8080/a?b#c", str("example.org")},
		{"http://bücher.example/x", str("xn--bcher-kva.example")},
		{"http://[::1]:80/", str("[::1]")},
		{"nope", nil},
		{"mailto:x@y", nil},
		{"", nil},
		{`https:\\a.example\b`, str("a.example")},
		{" https://A.example ", str("a.example")},
		// More cases, computed with Node's `new URL()` (the TypeScript SDK).
		{"http://127.1/", str("127.0.0.1")},
		{"http://0x7f.0.0.1/", str("127.0.0.1")},
		{"http://1.2.3/", str("1.2.0.3")},
		{"http://ex%61mple.com/", str("example.com")},
		{"http://a.com:65536/", nil},
		{"http://a.com:65535/", str("a.com")},
		{"http://ＥＸ.com/", str("ex.com")},
		{"http://[2001:DB8:0:0::1]/", str("[2001:db8::1]")},
		{"http://[::ffff:1.2.3.4]/", str("[::ffff:102:304]")},
		{"http://user:pw@Host.com/", str("host.com")},
		{"http:example.com", str("example.com")},
		{"http:///example.com", str("example.com")},
		{"http://a b.com/", nil},
		{"http://0300.0250.0.1/", str("192.168.0.1")},
		{"http://4294967296/", nil},
		{"http://256.1.1.1/", nil},
		{"http://a.com:/", str("a.com")},
		{"http://a.com:x/", nil},
		{"foo://Host.Example/p", str("host.example")},
		{"foo:/x", nil},
		{"http://example.com./", str("example.com.")},
		{"http://1.2.3.4.5/", nil},
		{"http://a.b.1/", nil},
		{"http://a@b@c.com/", str("c.com")},
		{"http://a.com?x@y", str("a.com")},
		{"http://[1:0:0:2:0:0:0:3]/", str("[1:0:0:2::3]")},
		{"http://１２７.0.0.1/", str("127.0.0.1")},
		{"http://a。com/", str("a.com")},
		{"http://0x/", str("0.0.0.0")},
		{"http://%7f.1/", nil},
		{"ws://Ex.com:80/", str("ex.com")},
		{"file:///etc/x", nil},
		{`http://a.com\@b.com/`, str("a.com")},
	}
	for _, c := range cases {
		got := ReferrerHost(c.in)
		if (got == nil) != (c.want == nil) || (got != nil && *got != *c.want) {
			t.Errorf("ReferrerHost(%q) = %v; want %v", c.in, deref(got), deref(c.want))
		}
	}
}

func deref(s *string) string {
	if s == nil {
		return "<nil>"
	}
	return *s
}

func TestClassifyDeviceMatchesTypeScript(t *testing.T) {
	for ua, want := range map[string]string{
		"iPad": "tablet", "Windows Phone": "mobile", "Android Mobile": "mobile",
		"Android": "tablet", "iPhone": "mobile", "X11": "desktop", "": "desktop",
	} {
		if got := ClassifyDevice(ua); got != want {
			t.Errorf("ClassifyDevice(%q) = %s; want %s", ua, got, want)
		}
	}
}

func TestTruncateTSAndUTCDay(t *testing.T) {
	if got := TruncateTS(refAt, "hour"); got != 1796115600000 {
		t.Errorf("hour: %d", got)
	}
	if got := TruncateTS(refAt, "day"); got != 1796083200000 {
		t.Errorf("day: %d", got)
	}
	if got := TruncateTS(-1, "day"); got != -86400000 {
		t.Errorf("negative: %d", got)
	}
	if got := UTCDay(refAt); got != "2026-12-01" {
		t.Errorf("UTCDay: %s", got)
	}
}

func TestIngestRules(t *testing.T) {
	ps, err := LoadProfiles()
	if err != nil {
		t.Fatal(err)
	}
	ic := IngestContext{Profile: ps.ByID["product"], App: "steward", Salts: fixedSalt{},
		Props: map[string][]string{"report.exported": {"format"}}}
	ctx := context.Background()

	if row, err := Ingest(ctx, IngestInput{Kind: "view", At: refAt}, ic); row != nil || err != nil {
		t.Errorf("a view without a route is not recorded: %v, %v", row, err)
	}
	if _, err := Ingest(ctx, IngestInput{Kind: "event", At: refAt}, ic); err == nil {
		t.Error("an event needs a name")
	}
	row, err := Ingest(ctx, IngestInput{Kind: "event", Name: "report.exported", At: refAt, UserID: "u-1",
		Props: map[string]any{"format": "pdf", "owner": "x"}, IP: "203.0.113.7", UserAgent: "iPhone"}, ic)
	if err != nil || row == nil {
		t.Fatal(row, err)
	}
	if row.Props != `{"format":"pdf"}` || row.Device != "mobile" || row.Kind != "event" || row.Name != "report.exported" || row.Visitor == nil {
		t.Errorf("row: %+v", row)
	}
	row, err = Ingest(ctx, IngestInput{Kind: "event", Name: "other", At: refAt, Props: map[string]any{"format": "pdf"}}, ic)
	if err != nil || row.Props != "" || row.Visitor != nil {
		t.Errorf("no allow-list, no identity: %+v, %v", row, err)
	}
}
