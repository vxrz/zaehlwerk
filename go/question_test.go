package zaehlwerk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

const oneDay = `"period":{"from":"2026-12-01","to":"2026-12-01"}`

func decodeQuestion(t *testing.T, text string) Question {
	t.Helper()
	var q Question
	if err := json.Unmarshal([]byte(text), &q); err != nil {
		t.Fatal(err)
	}
	return q
}

func shapeOf(t *testing.T, q Question) string {
	t.Helper()
	b, err := json.Marshal(q)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestQuestionKeepsJavaScriptObjectOrder(t *testing.T) {
	q := decodeQuestion(t, `{"metrics":["events",1.50,1e21],"filters":{"zzz":["x"],"10":["a"],"4294967295":["c"],"9":["b"],"country":["DE"],"zzz":["y"]},`+oneDay+`,"Metrics":["clicks"]}`)
	want := `{"metrics":["events",1.5,1e+21],"filters":{"9":["b"],"10":["a"],"zzz":["y"],"4294967295":["c"],"country":["DE"]},` + oneDay + `,"Metrics":["clicks"]}`
	if got := shapeOf(t, q); got != want {
		t.Errorf("shape\n%s\nwant\n%s", got, want)
	}
	if got := fmt.Sprint(q.view().filterOrder); got != "[9 10 zzz 4294967295 country]" {
		t.Errorf("filter order %s", got)
	}
	// Keys are matched exactly: "Metrics" is not "metrics".
	if got := fmt.Sprint(q.Metrics); got != "[events]" {
		t.Errorf("metrics %s", got)
	}
}

func TestLiteralQuestionsCheckFiltersInByteOrder(t *testing.T) {
	q := Question{
		Metrics: []string{"events"},
		Filters: map[string][]string{"zzz": {"x"}, "country": {"DE"}, "10": {"a"}, "9": {"b"}},
		Period:  Period{"2026-12-01", "2026-12-01"},
	}
	if got := fmt.Sprint(q.view().filterOrder); got != "[9 10 country zzz]" {
		t.Errorf("filter order %s", got)
	}
	want := `{"metrics":["events"],"filters":{"9":["b"],"10":["a"],"country":["DE"],"zzz":["x"]},` + oneDay + `}`
	if got := shapeOf(t, q); got != want {
		t.Errorf("shape\n%s\nwant\n%s", got, want)
	}
	// A decoded question that is changed afterwards is a literal one.
	d := decodeQuestion(t, `{"metrics":["events"],"filters":{"zzz":["x"],"country":["DE"]},`+oneDay+`,"extra":1}`)
	d.Filters["9"] = []string{"b"}
	want = `{"metrics":["events"],"filters":{"9":["b"],"country":["DE"],"zzz":["x"]},` + oneDay + `}`
	if got := shapeOf(t, d); got != want {
		t.Errorf("changed shape\n%s\nwant\n%s", got, want)
	}
}

func TestAskRefusesFiltersInTheOrderAsked(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		var logged []AccessEntry
		z := newManual(t, db, Config{Profile: "workforce", OnAccess: func(_ context.Context, e AccessEntry) error {
			e.Question.Metrics[0] = "changed"
			logged = append(logged, e)
			return nil
		}}, nil)
		defer z.Close()
		ctx := context.Background()
		code := func(q Question) string {
			_, err := z.Ask(ctx, "admin-1", q)
			var ref *Refusal
			if !errors.As(err, &ref) {
				t.Fatalf("expected a refusal, got %v", err)
			}
			return ref.Code
		}
		asked := decodeQuestion(t, `{"metrics":["events"],"filters":{"zzz":["x"],"country":["DE"]},`+oneDay+`}`)
		if c := code(asked); c != "invalid_question" {
			t.Errorf("zzz first: %s", c)
		}
		literal := Question{Metrics: []string{"events"}, Filters: map[string][]string{"zzz": {"x"}, "country": {"DE"}},
			Period: Period{"2026-12-01", "2026-12-01"}}
		if c := code(literal); c != "not_allowed_by_profile" {
			t.Errorf("literal: %s", c)
		}
		// OnAccess gets a copy: changing it changes neither the caller's
		// question nor the logged one.
		if asked.Metrics[0] != "events" || literal.Metrics[0] != "events" {
			t.Errorf("OnAccess changed the caller's question")
		}
		lines := tableLinesOrdered(t, z.store.db, "access_log", []string{"question", "outcome"})
		if !strings.HasPrefix(lines[0], `{"metrics":["events"],"filters":{"zzz":["x"],"country":["DE"]}`) ||
			!strings.HasPrefix(lines[1], `{"metrics":["events"],"filters":{"country":["DE"],"zzz":["x"]}`) {
			t.Errorf("access log %q", lines)
		}
		if len(logged) != 2 || logged[0].Outcome != "invalid_question" {
			t.Errorf("OnAccess saw %+v", logged)
		}
	})
}

func TestDimensionsListPropsInUTF16Order(t *testing.T) {
	eachBackend(t, func(t *testing.T, db *testDB) {
		z := newManual(t, db, Config{Profile: "public-site",
			Props: map[string][]string{"a": {"￮", "\U0001F600", "z"}}}, nil)
		defer z.Close()
		got := fmt.Sprint(z.Dimensions())
		if want := "[kind name route module referrer_host device prop.z prop.\U0001F600 prop.￮]"; got != want {
			t.Errorf("dimensions %s, want %s", got, want)
		}
	})
}
