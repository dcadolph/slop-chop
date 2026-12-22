package sanitize

import (
	"cmp"
	"fmt"
	"slices"
	"unicode/utf8"
)

// UTF16Span is a half-open range of a text counted in UTF-16 code units, which is how
// JavaScript strings and the editors built on them count.
type UTF16Span struct {
	// Start is the index of the first unit in the range.
	Start int `json:"start"`
	// End is the index just past the last unit in the range.
	End int `json:"end"`
}

// UTF16Spans returns the range each finding covers in text, in UTF-16 units. The findings must
// be in offset order, as Check returns them, which keeps the conversion to one pass over the
// text however many findings there are.
func UTF16Spans(text string, findings []Finding) ([]UTF16Span, error) {
	byOffset := func(a, b Finding) int { return cmp.Compare(a.Offset, b.Offset) }
	if !slices.IsSortedFunc(findings, byOffset) {
		return nil, fmt.Errorf("%w: findings out of offset order", ErrLocate)
	}
	spans := make([]UTF16Span, len(findings))
	pos, units := 0, 0
	for i, f := range findings {
		if f.Offset < 0 || f.Offset+len(f.Match) > len(text) {
			return nil, fmt.Errorf("%w: match outside %d bytes of text", ErrLocate, len(text))
		}
		units += utf16Len(text[pos:f.Offset])
		pos = f.Offset
		spans[i] = UTF16Span{Start: units, End: units + utf16Len(f.Match)}
	}
	return spans, nil
}

// utf16Len returns how many UTF-16 units s takes. A rune outside the basic plane, such as an
// emoji, takes two.
func utf16Len(s string) int {
	n := 0
	for i := 0; i < len(s); {
		if s[i] < utf8.RuneSelf {
			i, n = i+1, n+1
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r > 0xFFFF {
			n++
		}
		i, n = i+size, n+1
	}
	return n
}
