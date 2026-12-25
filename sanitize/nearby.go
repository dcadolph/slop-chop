package sanitize

import (
	"math/bits"
	"regexp"
	"regexp/syntax"
	"strings"
)

// A long text holds nearly every word a pattern asks for somewhere, so testing the whole text
// rules out little. The words of one match sit close together, though. The line index records which
// lines hold which runs, and a pattern then scans only the lines where all its words are near
// enough to belong to one match. Like the rest of the prefilter it only ever errs toward scanning.

const (
	// nearbyMinBytes is the shortest text worth a line index. A shorter one scans fast enough.
	nearbyMinBytes = 4096
	// maxBlocks is how many blocks of lines the index tells apart.
	maxBlocks = 512
	// blockRows is how many hashed runs the index tells apart.
	blockRows = 1 << 12
	// maxReach is the most line breaks a match may cross before its pattern scans the whole text.
	maxReach = 8
	// noReach marks a pattern whose matches cannot be bounded, or whose anchors read past a line.
	noReach = -1
)

// blockSet is a set of blocks, one bit for each.
type blockSet [maxBlocks / 64]uint64

// lineIndex records which blocks of a text hold which runs. A block is one or more whole lines, and
// always starts at a line that is not blank, unless it is the first.
type lineIndex struct {
	// starts holds the offset where each block starts, and then the length of the text.
	starts []int
	// rows holds the blocks that contain each hashed run.
	rows [blockRows]blockSet
}

// newLineIndex returns the index of texts, or nil when the text is too short or is all one block.
// The texts are copies of one text that differ only in line breaks, and lines are read from the
// last, which has the fewest.
func newLineIndex(texts ...string) *lineIndex {
	lines := texts[len(texts)-1]
	// A form feed is white space to a pattern and ink to the line reader, so the two would disagree
	// on which lines are blank.
	if len(lines) < nearbyMinBytes || strings.Contains(lines, "\f") {
		return nil
	}
	starts := blockStarts(lines)
	if len(starts) < 3 {
		return nil
	}
	x := &lineIndex{starts: starts}
	for _, text := range texts {
		for b := range len(starts) - 1 {
			x.add(foldText(text[starts[b]:starts[b+1]]), b)
		}
	}
	return x
}

// blockStarts cuts text into at most maxBlocks blocks and returns where each starts, and then the
// length of the text.
func blockStarts(text string) []int {
	size := len(text)/(maxBlocks-1) + 1
	starts := []int{0}
	for pos := 0; ; {
		i := strings.IndexByte(text[pos:], '\n')
		if i < 0 {
			break
		}
		pos += i + 1
		if pos-starts[len(starts)-1] >= size && !blankFrom(text, pos) {
			starts = append(starts, pos)
		}
	}
	return append(starts, len(text))
}

// add records the runs of folded, the text of block b.
func (x *lineIndex) add(folded string, b int) {
	word, bit := b/64, uint64(1)<<(b%64)
	for i := 0; i+1 < len(folded); i++ {
		x.rows[pairRow(folded[i], folded[i+1])][word] |= bit
		if i+2 < len(folded) {
			x.rows[tripleRow(folded[i], folded[i+1], folded[i+2])][word] |= bit
		}
	}
}

// pairRow returns the row a two-byte run hashes to.
func pairRow(a, b byte) uint32 { return pairBit(a, b) * 2654435761 >> 20 }

// tripleRow returns the row a three-byte run hashes to.
func tripleRow(a, b, c byte) uint32 { return tripleBit(a, b, c) >> (gramBits - 12) }

// blocksWith returns the blocks that may hold s.
func (x *lineIndex) blocksWith(s string) blockSet {
	var set blockSet
	for i := range set {
		set[i] = ^uint64(0)
	}
	// A string with a line break in it may lie across two blocks.
	if strings.Contains(s, "\n") {
		return set
	}
	if len(s) == 2 {
		return x.rows[pairRow(s[0], s[1])]
	}
	for i := 0; i+2 < len(s); i++ {
		row := &x.rows[tripleRow(s[i], s[i+1], s[i+2])]
		for w := range set {
			set[w] &= row[w]
		}
	}
	return set
}

// spans returns the parts of the text that hold every match of a pattern with this need and reach.
// A match touches at most reach+1 blocks in a row. Each part runs one block further, so that a
// match which ends at a line break still sees what follows it.
func (x *lineIndex) spans(n need, reach int) [][2]int {
	var from blockSet
	for i := range from {
		from[i] = ^uint64(0)
	}
	for _, group := range n {
		var has blockSet
		for _, s := range group {
			set := x.blocksWith(s)
			for w := range has {
				has[w] |= set[w]
			}
		}
		// A match that starts in one block may hold the string in any block it reaches.
		near := has
		for range reach {
			has = has.back()
			for w := range near {
				near[w] |= has[w]
			}
		}
		for w := range from {
			from[w] &= near[w]
		}
	}
	var out [][2]int
	blocks := len(x.starts) - 1
	for w, set := range from {
		for ; set != 0; set &= set - 1 {
			b := w*64 + bits.TrailingZeros64(set)
			if b >= blocks {
				return out
			}
			start, end := x.starts[b], x.starts[min(b+reach+2, blocks)]
			if n := len(out); n > 0 && start <= out[n-1][1] {
				out[n-1][1] = end
			} else {
				out = append(out, [2]int{start, end})
			}
		}
	}
	return out
}

// back returns the set with every block moved to the one before it.
func (s blockSet) back() blockSet {
	for w := range s {
		s[w] >>= 1
		if w+1 < len(s) {
			s[w] |= s[w+1] << 63
		}
	}
	return s
}

// findNear returns what re.FindAllStringSubmatchIndex returns, and scans only the parts of text that
// may hold a match. The need and the reach are those of the pattern of re, and grams describes text.
func findNear(re *regexp.Regexp, n need, reach int, text string, grams *gramIndex) [][]int {
	if !n.mayMatch(grams) {
		return nil
	}
	if grams == nil || grams.lines == nil || reach == noReach || len(n) == 0 {
		return re.FindAllStringSubmatchIndex(text, -1)
	}
	var out [][]int
	for _, span := range grams.lines.spans(n, reach) {
		for _, loc := range re.FindAllStringSubmatchIndex(text[span[0]:span[1]], -1) {
			for i := range loc {
				if loc[i] >= 0 {
					loc[i] += span[0]
				}
			}
			out = append(out, loc)
		}
	}
	return out
}

// reachOf returns how many times a match of pattern can go from one line that is not blank to the
// next, or noReach when that has no useful bound or when an anchor could read the end of a part as
// the end of the text.
func reachOf(pattern string) int {
	re, err := syntax.Parse(pattern, syntax.Perl)
	if err != nil {
		return noReach
	}
	if n := crossings(re); n <= maxReach {
		return n
	}
	return noReach
}

// crossings returns how many line breaks a match of re can cross, or more than maxReach when there
// is no bound. A run of white space crosses one, since a blank line belongs to the line above it.
func crossings(re *syntax.Regexp) int {
	const unbounded = maxReach + 1
	switch re.Op {
	case syntax.OpBeginText, syntax.OpEndText, syntax.OpEndLine, syntax.OpNoWordBoundary:
		return unbounded
	case syntax.OpLiteral:
		return min(unbounded, strings.Count(string(re.Rune), "\n"))
	case syntax.OpAnyChar:
		return 1
	case syntax.OpCharClass:
		if holdsBreak(re.Rune) {
			return 1
		}
		return 0
	case syntax.OpStar, syntax.OpPlus, syntax.OpRepeat:
		sub := re.Sub[0]
		n := crossings(sub)
		switch {
		case n == 0 || n == unbounded:
			return n
		case sub.Op == syntax.OpCharClass && onlySpace(sub.Rune):
			return 1
		case re.Op == syntax.OpRepeat && re.Max >= 0:
			return min(unbounded, n*re.Max)
		}
		return unbounded
	case syntax.OpAlternate:
		most := 0
		for _, sub := range re.Sub {
			most = max(most, crossings(sub))
		}
		return most
	}
	sum := 0
	for _, sub := range re.Sub {
		sum = min(unbounded, sum+crossings(sub))
	}
	return sum
}

// holdsBreak reports whether a character class given as range pairs holds a line break.
func holdsBreak(pairs []rune) bool {
	for i := 0; i < len(pairs); i += 2 {
		if pairs[i] <= '\n' && '\n' <= pairs[i+1] {
			return true
		}
	}
	return false
}

// onlySpace reports whether a character class given as range pairs holds nothing but the characters
// a blank line is made of.
func onlySpace(pairs []rune) bool {
	for i := 0; i < len(pairs); i += 2 {
		for r := pairs[i]; r <= pairs[i+1]; r++ {
			if r != ' ' && r != '\t' && r != '\n' && r != '\r' && r != '\f' {
				return false
			}
		}
	}
	return true
}
