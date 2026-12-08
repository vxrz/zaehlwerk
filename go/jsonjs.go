package zaehlwerk

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strings"
	"unicode/utf16"
)

// The compliance description is compared byte for byte with the output of
// JavaScript's JSON.stringify. encoding/json differs in a few places (it
// escapes < > & and U+2028, and sorts map keys by bytes), so the text is
// written again here from the decoded tokens.

// orderedObject is a JSON object that keeps the order of its keys.
type orderedObject struct {
	keys []string
	vals []any
}

func decodeOrdered(dec *json.Decoder) (any, error) {
	t, err := dec.Token()
	if err != nil {
		return nil, err
	}
	d, isDelim := t.(json.Delim)
	if !isDelim {
		return t, nil
	}
	if d == '[' {
		list := []any{}
		for dec.More() {
			v, err := decodeOrdered(dec)
			if err != nil {
				return nil, err
			}
			list = append(list, v)
		}
		_, err = dec.Token()
		return list, err
	}
	o := &orderedObject{}
	for dec.More() {
		k, err := dec.Token()
		if err != nil {
			return nil, err
		}
		v, err := decodeOrdered(dec)
		if err != nil {
			return nil, err
		}
		o.keys = append(o.keys, k.(string))
		o.vals = append(o.vals, v)
	}
	_, err = dec.Token()
	return o, err
}

// jsString quotes a string as JSON.stringify does.
func jsString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"':
			b.WriteString(`\"`)
		case r == '\\':
			b.WriteString(`\\`)
		case r == '\b':
			b.WriteString(`\b`)
		case r == '\f':
			b.WriteString(`\f`)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\r':
			b.WriteString(`\r`)
		case r == '\t':
			b.WriteString(`\t`)
		case r < 0x20:
			fmt.Fprintf(&b, `\u%04x`, r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

// lessUTF16 orders strings by UTF-16 code unit, as Array.prototype.sort does.
func lessUTF16(a, b string) bool {
	x, y := utf16.Encode([]rune(a)), utf16.Encode([]rune(b))
	for i := 0; i < len(x) && i < len(y); i++ {
		if x[i] != y[i] {
			return x[i] < y[i]
		}
	}
	return len(x) < len(y)
}

func writeJS(b *strings.Builder, v any, sortKeys bool) {
	switch v := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		fmt.Fprint(b, v)
	case json.Number:
		b.WriteString(v.String())
	case string:
		b.WriteString(jsString(v))
	case []any:
		b.WriteByte('[')
		for i, e := range v {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJS(b, e, sortKeys)
		}
		b.WriteByte(']')
	case *orderedObject:
		idx := make([]int, len(v.keys))
		for i := range idx {
			idx[i] = i
		}
		if sortKeys {
			sort.SliceStable(idx, func(i, j int) bool { return lessUTF16(v.keys[idx[i]], v.keys[idx[j]]) })
		}
		b.WriteByte('{')
		for n, i := range idx {
			if n > 0 {
				b.WriteByte(',')
			}
			b.WriteString(jsString(v.keys[i]))
			b.WriteByte(':')
			writeJS(b, v.vals[i], sortKeys)
		}
		b.WriteByte('}')
	}
}

// jsJSON encodes v like JSON.stringify without indentation, with keys in
// the order of the struct fields. With sortKeys, keys are sorted at every
// level instead (the canonical form the fingerprint is taken over).
func jsJSON(v any, sortKeys bool) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	dec := json.NewDecoder(&buf)
	dec.UseNumber()
	tree, err := decodeOrdered(dec)
	if err != nil && err != io.EOF {
		return "", err
	}
	var b strings.Builder
	writeJS(&b, tree, sortKeys)
	return b.String(), nil
}
