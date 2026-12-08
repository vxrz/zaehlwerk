package zaehlwerk

import (
	"net/url"
	"strings"
	"unicode"
)

// ReferrerHost is the lowercase host of a referrer URL, as the WHATWG URL
// `hostname` gives it for ordinary web addresses: no port, path or query.
// It returns nil for an empty or invalid referrer, or one without a host.
// Non-ASCII hosts come out as punycode. The rarer WHATWG host rules (IPv4
// written in hexadecimal or octal, full UTS #46 mapping) are not applied.
func ReferrerHost(referrer string) *string {
	if referrer == "" {
		return nil
	}
	// The URL parser drops tabs and newlines and trims control characters
	// and spaces at both ends.
	s := strings.Map(func(r rune) rune {
		if r == '\t' || r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, referrer)
	s = strings.TrimFunc(s, func(r rune) bool { return r <= 0x20 })
	scheme, _, ok := strings.Cut(s, ":")
	if !ok {
		return nil
	}
	scheme = strings.ToLower(scheme)
	special := false
	switch scheme {
	case "http", "https", "ws", "wss", "ftp", "file":
		special = true
		// Special schemes read a backslash as a slash.
		s = scheme + s[len(scheme):]
		s = strings.ReplaceAll(s, `\`, "/")
	}
	u, err := url.Parse(s)
	if err != nil {
		return nil
	}
	host := u.Hostname()
	if host == "" {
		return nil
	}
	if strings.Contains(u.Host, "[") {
		host = "[" + host + "]" // hostname keeps the brackets of an IPv6 address
	}
	host = strings.ToLower(host)
	if special || !isASCII(host) {
		host = toASCIIHost(host)
	}
	if host == "" {
		return nil
	}
	return &host
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

// toASCIIHost converts each non-ASCII label to punycode.
func toASCIIHost(host string) string {
	if isASCII(host) {
		return host
	}
	labels := strings.Split(host, ".")
	for i, l := range labels {
		if !isASCII(l) {
			labels[i] = "xn--" + punycode(strings.Map(unicode.ToLower, l))
		}
	}
	return strings.Join(labels, ".")
}

// punycode is RFC 3492 encoding.
func punycode(label string) string {
	const (
		base, tMin, tMax, skew, damp = 36, 1, 26, 38, 700
		initialBias, initialN        = 72, 128
	)
	input := []rune(label)
	var out []byte
	for _, r := range input {
		if r < 0x80 {
			out = append(out, byte(r))
		}
	}
	b := len(out)
	h := b
	if b > 0 {
		out = append(out, '-')
	}
	digit := func(d int) byte {
		if d < 26 {
			return byte('a' + d)
		}
		return byte('0' + d - 26)
	}
	adapt := func(delta, points int, first bool) int {
		if first {
			delta /= damp
		} else {
			delta /= 2
		}
		delta += delta / points
		k := 0
		for delta > ((base-tMin)*tMax)/2 {
			delta /= base - tMin
			k += base
		}
		return k + (base-tMin+1)*delta/(delta+skew)
	}
	n, delta, bias := initialN, 0, initialBias
	for h < len(input) {
		m := int(^uint(0) >> 1)
		for _, r := range input {
			if int(r) >= n && int(r) < m {
				m = int(r)
			}
		}
		delta += (m - n) * (h + 1)
		n = m
		for _, r := range input {
			if int(r) < n {
				delta++
			}
			if int(r) == n {
				q := delta
				for k := base; ; k += base {
					t := k - bias
					if t < tMin {
						t = tMin
					} else if t > tMax {
						t = tMax
					}
					if q < t {
						break
					}
					out = append(out, digit(t+(q-t)%(base-t)))
					q = (q - t) / (base - t)
				}
				out = append(out, digit(q))
				bias = adapt(delta, h+1, h == b)
				delta = 0
				h++
			}
		}
		delta++
		n++
	}
	return string(out)
}
