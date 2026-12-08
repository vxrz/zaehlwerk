package zaehlwerk

import (
	"bytes"
	"encoding/json"
	"reflect"
	"sort"
	"strconv"
	"strings"
)

// A question decoded from JSON (the HTTP API) keeps what JSON.parse would
// see in TypeScript: the order of its filters, values of the wrong type,
// and the question as asked for the access log. A Question built in Go
// has none of that; it is read as the object its fields describe (see
// Question).

// jsValue is a JSON value as a question part: a string, or any other
// value as the text JSON.stringify writes for it.
type jsValue struct {
	s        string
	isString bool
	text     string
}

func (v jsValue) describe() string {
	if v.isString {
		return jsString(v.s)
	}
	return v.text
}

// askedQuestion is what UnmarshalJSON saw.
type askedQuestion struct {
	// shape is the question as JSON.stringify writes JSON.parse(text).
	shape string
	// fields are the exported fields as decoded; the rest of this struct
	// is used only while the Question still holds them.
	fields Question
	view   questionView
}

// questionView is a question as plan reads it.
type questionView struct {
	notObject bool
	metrics   []jsValue
	// dimsNotList: dimensions is there and neither a list nor null.
	dims        []jsValue
	dimsNotList bool
	// filterOrder is the filters' keys in JavaScript object order;
	// filters maps a key to its value, nil when that is not a list of
	// strings.
	filtersNotObject bool
	filterOrder      []string
	filters          map[string][]string
	from, to         string
	granularity      *jsValue
}

// UnmarshalJSON reads a question as JSON.parse does: keys are matched
// exactly, the last of a repeated key wins, filters keep their order,
// and a value of the wrong type is kept so that Ask refuses it as
// TypeScript does. It fails only on text that is not JSON.
func (q *Question) UnmarshalJSON(b []byte) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	tree, err := decodeOrdered(dec)
	if err != nil {
		return err
	}
	tree = jsOrder(tree)
	var shape strings.Builder
	writeJS(&shape, tree, false)
	*q = Question{}
	a := &askedQuestion{shape: shape.String()}
	obj, ok := tree.(*orderedObject)
	if !ok {
		// A list is an object to TypeScript, one without a metrics key.
		_, isList := tree.([]any)
		a.view.notObject = !isList
		a.fields = *q
		q.asked = a
		return nil
	}
	get := func(k string) (any, bool) {
		for i, key := range obj.keys {
			if key == k {
				return obj.vals[i], true
			}
		}
		return nil, false
	}
	if v, ok := get("metrics"); ok {
		if list, ok := v.([]any); ok {
			q.Metrics = []string{}
			for _, x := range list {
				jv := toJSValue(x)
				a.view.metrics = append(a.view.metrics, jv)
				if jv.isString {
					q.Metrics = append(q.Metrics, jv.s)
				}
			}
		}
	}
	if v, ok := get("dimensions"); ok && v != nil {
		if list, ok := v.([]any); ok {
			q.Dimensions = []string{}
			for _, x := range list {
				jv := toJSValue(x)
				a.view.dims = append(a.view.dims, jv)
				if jv.isString {
					q.Dimensions = append(q.Dimensions, jv.s)
				}
			}
		} else {
			a.view.dimsNotList = true
		}
	}
	if v, ok := get("filters"); ok && v != nil {
		if f, ok := v.(*orderedObject); ok {
			q.Filters = map[string][]string{}
			a.view.filters = map[string][]string{}
			for i, k := range f.keys {
				a.view.filterOrder = append(a.view.filterOrder, k)
				var values []string
				if list, ok := f.vals[i].([]any); ok {
					values = []string{}
					for _, x := range list {
						s, ok := x.(string)
						if !ok {
							values = nil
							break
						}
						values = append(values, s)
					}
				}
				a.view.filters[k] = values
				q.Filters[k] = values
			}
		} else {
			a.view.filtersNotObject = true
		}
	}
	if v, ok := get("period"); ok {
		if p, ok := v.(*orderedObject); ok {
			for i, k := range p.keys {
				s, _ := p.vals[i].(string)
				switch k {
				case "from":
					q.Period.From = s
				case "to":
					q.Period.To = s
				}
			}
		}
	}
	if v, ok := get("granularity"); ok {
		jv := toJSValue(v)
		a.view.granularity = &jv
		if jv.isString {
			q.Granularity = jv.s
		}
	}
	a.view.from, a.view.to = q.Period.From, q.Period.To
	a.fields = q.copyFields()
	q.asked = a
	return nil
}

func toJSValue(x any) jsValue {
	if s, ok := x.(string); ok {
		return jsValue{s: s, isString: true}
	}
	var b strings.Builder
	writeJS(&b, x, false)
	return jsValue{text: b.String()}
}

// isArrayIndex says whether a key is one JavaScript lists first in an
// object: a canonical integer from 0 to 2^32 - 2.
func isArrayIndex(k string) bool {
	if k == "" || len(k) > 10 || (len(k) > 1 && k[0] == '0') {
		return false
	}
	n, err := strconv.ParseUint(k, 10, 64)
	return err == nil && n <= 4294967294 && strconv.FormatUint(n, 10) == k
}

// jsOrderKeys puts keys in JavaScript object order: array indexes first,
// ascending, then the other keys in the order given.
func jsOrderKeys(keys []string) []string {
	var idx, rest []string
	for _, k := range keys {
		if isArrayIndex(k) {
			idx = append(idx, k)
		} else {
			rest = append(rest, k)
		}
	}
	sort.Slice(idx, func(i, j int) bool {
		a, _ := strconv.ParseUint(idx[i], 10, 64)
		b, _ := strconv.ParseUint(idx[j], 10, 64)
		return a < b
	})
	return append(idx, rest...)
}

// jsOrder makes a decoded tree what JSON.parse gives: a repeated key
// keeps its first place and its last value, objects list their keys in
// JavaScript object order, and numbers are written as JavaScript writes
// them.
func jsOrder(v any) any {
	switch v := v.(type) {
	case []any:
		out := make([]any, len(v))
		for i, x := range v {
			out[i] = jsOrder(x)
		}
		return out
	case *orderedObject:
		vals := map[string]any{}
		var keys []string
		for i, k := range v.keys {
			if _, seen := vals[k]; !seen {
				keys = append(keys, k)
			}
			vals[k] = jsOrder(v.vals[i])
		}
		o := &orderedObject{}
		for _, k := range jsOrderKeys(keys) {
			o.keys = append(o.keys, k)
			o.vals = append(o.vals, vals[k])
		}
		return o
	case json.Number:
		f, err := v.Float64()
		if err != nil {
			return v
		}
		return json.Number(jsNumber(f))
	}
	return v
}

// copyFields is a deep copy of the exported fields.
func (q Question) copyFields() Question {
	c := Question{Period: q.Period, Granularity: q.Granularity}
	if q.Metrics != nil {
		c.Metrics = append([]string{}, q.Metrics...)
	}
	if q.Dimensions != nil {
		c.Dimensions = append([]string{}, q.Dimensions...)
	}
	if q.Filters != nil {
		c.Filters = make(map[string][]string, len(q.Filters))
		for k, v := range q.Filters {
			if v != nil {
				v = append([]string{}, v...)
			}
			c.Filters[k] = v
		}
	}
	return c
}

// clone is a deep copy that keeps what UnmarshalJSON saw.
func (q Question) clone() Question {
	c := q.copyFields()
	c.asked = q.asked
	return c
}

// current is what UnmarshalJSON saw, if the fields still hold it.
func (q Question) current() *askedQuestion {
	if q.asked == nil || !reflect.DeepEqual(q.copyFields(), q.asked.fields) {
		return nil
	}
	return q.asked
}

// view is the question as plan reads it.
func (q Question) view() questionView {
	if a := q.current(); a != nil {
		return a.view
	}
	v := questionView{from: q.Period.From, to: q.Period.To, filters: q.Filters}
	for _, m := range q.Metrics {
		v.metrics = append(v.metrics, jsValue{s: m, isString: true})
	}
	for _, d := range q.Dimensions {
		v.dims = append(v.dims, jsValue{s: d, isString: true})
	}
	v.filterOrder = q.filterKeys()
	if q.Granularity != "" {
		v.granularity = &jsValue{s: q.Granularity, isString: true}
	}
	return v
}

// filterKeys orders the keys of Filters as JavaScript would list an
// object whose keys were added in byte order: array indexes first.
func (q Question) filterKeys() []string {
	keys := make([]string, 0, len(q.Filters))
	for k := range q.Filters {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return jsOrderKeys(keys)
}

// MarshalJSON writes the question as the access log records it: as asked
// when it was decoded from JSON and not changed since; otherwise the
// fields that are set (nil lists and maps, and an empty Granularity, are
// left out), filters in the order of filterKeys.
func (q Question) MarshalJSON() ([]byte, error) {
	if a := q.current(); a != nil {
		return []byte(a.shape), nil
	}
	var b strings.Builder
	b.WriteByte('{')
	n := 0
	field := func(k string) {
		if n > 0 {
			b.WriteByte(',')
		}
		n++
		b.WriteString(jsString(k) + ":")
	}
	list := func(l []string) {
		b.WriteByte('[')
		for i, s := range l {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString(jsString(s))
		}
		b.WriteByte(']')
	}
	if q.Metrics != nil {
		field("metrics")
		list(q.Metrics)
	}
	if q.Dimensions != nil {
		field("dimensions")
		list(q.Dimensions)
	}
	if q.Filters != nil {
		field("filters")
		b.WriteByte('{')
		for i, k := range q.filterKeys() {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString(jsString(k) + ":")
			if q.Filters[k] == nil {
				b.WriteString("null")
			} else {
				list(q.Filters[k])
			}
		}
		b.WriteByte('}')
	}
	field("period")
	b.WriteString(`{"from":` + jsString(q.Period.From) + `,"to":` + jsString(q.Period.To) + "}")
	if q.Granularity != "" {
		field("granularity")
		b.WriteString(jsString(q.Granularity))
	}
	b.WriteByte('}')
	return []byte(b.String()), nil
}
