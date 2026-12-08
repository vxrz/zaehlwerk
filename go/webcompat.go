package zaehlwerk

import (
	"bytes"
	"strings"
	"unicode/utf8"
)

// Helpers that read web input as JavaScript and the URL standard do, so
// that the HTTP API answers the same questions the same way as the
// TypeScript SDK.

// isJSSpace reports the characters String.prototype.trim and \s know:
// white space and line terminators, with U+FEFF and without U+0085.
func isJSSpace(r rune) bool {
	switch {
	case r == '\t', r == '\n', r == '\v', r == '\f', r == '\r', r == ' ':
		return true
	case r == 0xA0, r == 0x1680, r >= 0x2000 && r <= 0x200A:
		return true
	case r == 0x2028, r == 0x2029, r == 0x202F, r == 0x205F, r == 0x3000, r == 0xFEFF:
		return true
	}
	return false
}

// jsTrim is String.prototype.trim.
func jsTrim(s string) string { return strings.TrimFunc(s, isJSSpace) }

// hasJSSpace reports whether s contains a character \s matches.
func hasJSSpace(s string) bool { return strings.IndexFunc(s, isJSSpace) >= 0 }

// decodeUTF8 is TextDecoder's decode: invalid bytes become U+FFFD, one
// for each maximal invalid subpart, and a leading byte order mark goes.
func decodeUTF8(b []byte) string { return lossyUTF8(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf"))) }

// lossyUTF8 replaces invalid bytes with U+FFFD, one for each maximal
// invalid subpart.
func lossyUTF8(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	var sb strings.Builder
	for i := 0; i < len(b); {
		r, n := utf8.DecodeRune(b[i:])
		if r != utf8.RuneError || n != 1 {
			sb.WriteRune(r)
			i += n
			continue
		}
		sb.WriteRune(utf8.RuneError)
		i += 1 + invalidTail(b[i:])
	}
	return sb.String()
}

// invalidTail counts the continuation bytes that belong to the invalid
// sequence that starts with b[0] (the rest of its maximal subpart).
func invalidTail(b []byte) int {
	lo, hi, need := byte(0x80), byte(0xBF), 0
	switch c := b[0]; {
	case c >= 0xC2 && c <= 0xDF:
		need = 1
	case c == 0xE0:
		lo, need = 0xA0, 2
	case c >= 0xE1 && c <= 0xEC, c == 0xEE, c == 0xEF:
		need = 2
	case c == 0xED:
		hi, need = 0x9F, 2
	case c == 0xF0:
		lo, need = 0x90, 3
	case c >= 0xF1 && c <= 0xF3:
		need = 3
	case c == 0xF4:
		hi, need = 0x8F, 3
	}
	n := 0
	for n < need && 1+n < len(b) && b[1+n] >= lo && b[1+n] <= hi {
		n++
		lo, hi = 0x80, 0xBF
	}
	return n
}

type queryPair struct{ key, value string }

// parseQuery is URLSearchParams: pairs in order, empty pieces skipped,
// "+" a space, percent escapes decoded when they are valid and left as
// they are when not, invalid UTF-8 replaced.
func parseQuery(raw string) []queryPair {
	var out []queryPair
	for _, piece := range strings.Split(raw, "&") {
		if piece == "" {
			continue
		}
		k, v, _ := strings.Cut(piece, "=")
		out = append(out, queryPair{formDecode(k), formDecode(v)})
	}
	return out
}

func formDecode(s string) string {
	s = strings.ReplaceAll(s, "+", " ")
	if !strings.Contains(s, "%") {
		return lossyUTF8([]byte(s))
	}
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) && isHex(s[i+1]) && isHex(s[i+2]) {
			b = append(b, unhex(s[i+1])<<4|unhex(s[i+2]))
			i += 2
			continue
		}
		b = append(b, s[i])
	}
	return lossyUTF8(b)
}

func unhex(c byte) byte {
	switch {
	case c >= 'a':
		return c - 'a' + 10
	case c >= 'A':
		return c - 'A' + 10
	}
	return c - '0'
}

// queryEncode percent-encodes a query as the URL standard's parser
// writes it: control characters, space, ", #, <, >, ' and everything
// outside ASCII; existing escapes stay. Tab, CR and LF are dropped, as
// the URL standard does.
func queryEncode(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c == '\t' || c == '\r' || c == '\n' {
			continue
		}
		if c <= 0x20 || c >= 0x7F || c == '"' || c == '#' || c == '<' || c == '>' || c == '\'' {
			b.WriteString("%" + string("0123456789ABCDEF"[c>>4]) + string("0123456789ABCDEF"[c&15]))
			continue
		}
		b.WriteByte(c)
	}
	return b.String()
}
