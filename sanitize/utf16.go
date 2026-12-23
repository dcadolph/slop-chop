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
	at := utf16Counter{text: text}
	for i, f := range findings {
		if f.Offset < 0 || f.Offset+len(f.Match) > len(text) {
			return nil, fmt.Errorf("%w: match outside %d bytes of text", ErrLocate, len(text))
		}
		start := at.units(f.Offset)
		spans[i] = UTF16Span{Start: start, End: start + UTF16Len(f.Match)}
	}
	return spans, nil
}

// InUTF16 returns the score of text with the place of its worst window counted in UTF-16 units
// instead of bytes.
func (s Score) InUTF16(text string) Score {
	if s.Worst == nil {
		return s
	}
	w := *s.Worst
	end := w.Offset + w.Length
	w.Length = UTF16Len(text[w.Offset:end])
	w.Offset = UTF16Len(text[:w.Offset])
	s.Worst = &w
	return s
}

// ByteOffset returns the byte offset of a UTF-16 index of text. An index past the end gives the
// end, and one inside a character gives the start of that character.
func ByteOffset(text string, units int) int {
	for i, r := range text {
		units -= UTF16Len(string(r))
		if units < 0 {
			return i
		}
	}
	return len(text)
}

// utf16Counter converts byte offsets of a text to UTF-16 units in one forward pass, so the
// offsets must be asked for in order.
type utf16Counter struct {
	// text is the text the offsets index.
	text string
	// pos is the last offset asked for.
	pos int
	// count is the number of units before pos.
	count int
}

// units returns how many UTF-16 units come before offset.
func (c *utf16Counter) units(offset int) int {
	c.count += UTF16Len(c.text[c.pos:offset])
	c.pos = offset
	return c.count
}

// UTF16Len returns how many UTF-16 units s takes. A rune outside the basic plane, such as an
// emoji, takes two.
func UTF16Len(s string) int {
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
