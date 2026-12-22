package sanitize

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Edit replaces one range of a text. The range counts UTF-16 units, the way editors do.
type Edit struct {
	UTF16Span
	// Text is what goes in place of the range. It is empty for a cut.
	Text string `json:"text"`
}

// Edits returns the changes that turn before into after, in text order and disjoint. Each covers
// whole words and leaves the text around it alone, so an editor can apply them without moving
// the cursor and a reader can judge them one at a time.
func Edits(before, after string) []Edit {
	was, now := strings.SplitAfter(before, "\n"), strings.SplitAfter(after, "\n")
	var hunks []hunk
	b, a := 0, 0
	for _, h := range diffTokens(was, now) {
		// Lines outside a hunk are equal, so both offsets move by the same amount.
		b0 := b + joinedLen(was[h.b0-h.lead:h.b0])
		a0 := a + joinedLen(now[h.a0-h.lead:h.a0])
		b, a = b0+joinedLen(was[h.b0:h.b1]), a0+joinedLen(now[h.a0:h.a1])
		if h.b1-h.b0 != h.a1-h.a0 {
			hunks = append(hunks, wordHunks(before, after, hunk{b0: b0, b1: b, a0: a0, a1: a})...)
			continue
		}
		// The same number of lines changed on each side, so they pair up.
		for i := range h.b1 - h.b0 {
			b1, a1 := b0+len(was[h.b0+i]), a0+len(now[h.a0+i])
			hunks = append(hunks, wordHunks(before, after, hunk{b0: b0, b1: b1, a0: a0, a1: a1})...)
			b0, a0 = b1, a1
		}
	}
	at := utf16Counter{text: before}
	edits := make([]Edit, len(hunks))
	for i, h := range hunks {
		start := at.units(h.b0)
		edits[i] = Edit{UTF16Span: UTF16Span{Start: start, End: at.units(h.b1)}, Text: after[h.a0:h.a1]}
	}
	return edits
}

// hunk is a range [b0, b1) of one sequence that became [a0, a1) of another.
type hunk struct {
	b0, b1, a0, a1 int
	// lead is how many equal elements sit between the hunk and the one before it.
	lead int
}

// wordHunks splits a changed stretch of text into hunks of whole words.
func wordHunks(before, after string, h hunk) []hunk {
	was, now := wordTokens(before[h.b0:h.b1]), wordTokens(after[h.a0:h.a1])
	var out []hunk
	b, a := h.b0, h.a0
	for _, w := range diffTokens(was, now) {
		b += joinedLen(was[w.b0-w.lead : w.b0])
		a += joinedLen(now[w.a0-w.lead : w.a0])
		t := hunk{b0: b, b1: b + joinedLen(was[w.b0:w.b1]), a0: a, a1: a + joinedLen(now[w.a0:w.a1])}
		b, a = t.b1, t.a1
		out = append(out, trimHunk(before, after, t))
	}
	return out
}

// trimHunk drops the pieces both sides of a hunk share at its ends, such as the space after a
// swapped word. A piece is a word, a run of spaces, or one other character.
func trimHunk(before, after string, h hunk) hunk {
	for h.b0 < h.b1 && h.a0 < h.a1 {
		n := pieceLen(before[h.b0:h.b1])
		if n != pieceLen(after[h.a0:h.a1]) || before[h.b0:h.b0+n] != after[h.a0:h.a0+n] {
			break
		}
		h.b0, h.a0 = h.b0+n, h.a0+n
	}
	was, now := pieces(before[h.b0:h.b1]), pieces(after[h.a0:h.a1])
	for len(was) > 0 && len(now) > 0 && was[len(was)-1] == now[len(now)-1] {
		n := len(was[len(was)-1])
		h.b1, h.a1 = h.b1-n, h.a1-n
		was, now = was[:len(was)-1], now[:len(now)-1]
	}
	return h
}

// wordTokens splits text into words and single characters, each with the spaces after it. The
// spaces ride along because a space matches any other space, which would pair up the gaps of
// two unrelated phrases.
func wordTokens(text string) []string {
	var out []string
	for text != "" {
		n := pieceLen(text)
		if r, _ := utf8.DecodeRuneInString(text); !unicode.IsSpace(r) && n < len(text) {
			if next, _ := utf8.DecodeRuneInString(text[n:]); unicode.IsSpace(next) {
				n += pieceLen(text[n:])
			}
		}
		out, text = append(out, text[:n]), text[n:]
	}
	return out
}

// pieces splits text into words, runs of spaces, and other characters.
func pieces(text string) []string {
	var out []string
	for text != "" {
		n := pieceLen(text)
		out, text = append(out, text[:n]), text[n:]
	}
	return out
}

// pieceLen returns the length of the word, run of spaces, or other character that opens text.
// An apostrophe or a hyphen between letters belongs to its word, and a combining mark belongs to
// what it follows.
func pieceLen(text string) int {
	first, n := utf8.DecodeRuneInString(text)
	word, space := wordRune(first), unicode.IsSpace(first)
	for n < len(text) {
		r, size := utf8.DecodeRuneInString(text[n:])
		switch {
		case unicode.Is(unicode.M, r), space && unicode.IsSpace(r), word && wordRune(r):
			n += size
			continue
		case word && strings.ContainsRune("'’-", r):
			if next, _ := utf8.DecodeRuneInString(text[n+size:]); wordRune(next) {
				n += size
				continue
			}
		}
		break
	}
	return n
}

// wordRune reports whether r is part of a word.
func wordRune(r rune) bool {
	return r != utf8.RuneError && (unicode.IsLetter(r) || unicode.IsDigit(r))
}

// joinedLen returns the total length of tokens.
func joinedLen(tokens []string) int {
	n := 0
	for _, t := range tokens {
		n += len(t)
	}
	return n
}

// maxDiffSteps bounds the search in diffTokens. Its memory grows with the square of the steps,
// and texts this far apart read as one rewrite anyway.
const maxDiffSteps = 2000

// diffTokens returns the hunks that turn was into now, with the fewest tokens changed. It is
// Myers' greedy search. Texts too far apart come back as one hunk.
func diffTokens(was, now []string) []hunk {
	head := 0
	for head < len(was) && head < len(now) && was[head] == now[head] {
		head++
	}
	tail := 0
	for tail < len(was)-head && tail < len(now)-head && was[len(was)-1-tail] == now[len(now)-1-tail] {
		tail++
	}
	b, a := was[head:len(was)-tail], now[head:len(now)-tail]
	if len(b) == 0 && len(a) == 0 {
		return nil
	}
	whole := []hunk{{b0: head, b1: head + len(b), a0: head, a1: head + len(a), lead: head}}
	if len(b) == 0 || len(a) == 0 {
		return whole
	}
	limit := min(len(b)+len(a), maxDiffSteps)
	// reach[k+limit] is the furthest index into b on diagonal k, where k is the index into b
	// less the index into a. trace keeps the part of it each step read.
	reach := make([]int32, 2*limit+2)
	var trace [][]int32
	for d := 0; d <= limit; d++ {
		trace = append(trace, slices.Clone(reach[limit-d:limit+d+2]))
		for k := -d; k <= d; k += 2 {
			x := 0
			if k == -d || (k != d && reach[limit+k-1] < reach[limit+k+1]) {
				x = int(reach[limit+k+1])
			} else {
				x = int(reach[limit+k-1]) + 1
			}
			for x < len(b) && x-k < len(a) && b[x] == a[x-k] {
				x++
			}
			reach[limit+k] = int32(x) //nolint:gosec // A token index fits.
			if x >= len(b) && x-k >= len(a) {
				return walkTrace(trace, len(b), len(a), head)
			}
		}
	}
	return whole
}

// walkTrace follows the steps of a finished search back from the end and joins neighboring
// steps into hunks. head is how many equal tokens came before the search.
func walkTrace(trace [][]int32, x, y, head int) []hunk {
	var out []hunk
	for d := len(trace) - 1; d > 0; d-- {
		// Entry i of a step's row is diagonal i-d.
		row, k := trace[d], x-y
		down := k == -d || (k != d && row[k-1+d] < row[k+1+d])
		prev := k - 1
		if down {
			prev = k + 1
		}
		px := int(row[prev+d])
		py := px - prev
		// The step ends where the equal run after it starts.
		ex, ey := px+1, py
		if down {
			ex, ey = px, py+1
		}
		if n := len(out); n > 0 && out[n-1].b0 == ex+head && out[n-1].a0 == ey+head {
			out[n-1].b0, out[n-1].a0 = px+head, py+head
		} else {
			out = append(out, hunk{b0: px + head, b1: ex + head, a0: py + head, a1: ey + head})
		}
		x, y = px, py
	}
	slices.Reverse(out)
	end := 0
	for i := range out {
		out[i].lead = out[i].b0 - end
		end = out[i].b1
	}
	return out
}
