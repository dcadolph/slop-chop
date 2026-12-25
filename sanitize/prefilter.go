package sanitize

import (
	"regexp/syntax"
	"strings"
	"unicode"
	"unicode/utf8"
)

// The prefilter skips a rule whose pattern cannot match a text. Most patterns hold a word
// every match must contain, and most texts hold few of those words, so testing for the word
// first saves nearly every scan. The test only ever errs toward scanning, so it changes how
// long a check takes and never what the check finds.

const (
	// maxExact bounds how many strings a pattern may expand to before the analysis stops
	// enumerating them.
	maxExact = 64
	// minGram is the shortest required string worth testing for.
	minGram = 2
	// gramBits sizes the table of hashed three-byte runs.
	gramBits = 16
)

// need lists what a pattern requires: a match contains at least one string from every group.
// The strings are folded the way foldText folds a text. An empty need rules nothing out.
type need [][]string

// gramIndex records which two-byte and three-byte runs a text holds, folded for case.
type gramIndex struct {
	// pairs holds one bit per two-byte run.
	pairs [1 << 16 / 64]uint64
	// triples holds one bit per hashed three-byte run.
	triples [1 << gramBits / 64]uint64
	// lines tells which lines hold the runs. It is nil for a text too short to need it.
	lines *lineIndex
}

// newGramIndex returns the index of every run in texts, which are a text and, after it, any copies
// of it with line breaks joined.
func newGramIndex(texts ...string) *gramIndex {
	g := &gramIndex{lines: newLineIndex(texts...)}
	for _, text := range texts {
		folded := foldText(text)
		for i := 0; i+1 < len(folded); i++ {
			p := pairBit(folded[i], folded[i+1])
			g.pairs[p/64] |= 1 << (p % 64)
			if i+2 < len(folded) {
				t := tripleBit(folded[i], folded[i+1], folded[i+2])
				g.triples[t/64] |= 1 << (t % 64)
			}
		}
	}
	return g
}

// pairBit returns the bit a two-byte run sets.
func pairBit(a, b byte) uint32 { return uint32(a)<<8 | uint32(b) }

// tripleBit returns the bit a three-byte run hashes to.
func tripleBit(a, b, c byte) uint32 {
	return (uint32(a)<<16 | uint32(b)<<8 | uint32(c)) * 2654435761 >> (32 - gramBits)
}

// mayContain reports whether the indexed text may hold s. A false answer is certain.
func (g *gramIndex) mayContain(s string) bool {
	if len(s) == 2 {
		p := pairBit(s[0], s[1])
		return g.pairs[p/64]&(1<<(p%64)) != 0
	}
	for i := 0; i+2 < len(s); i++ {
		t := tripleBit(s[i], s[i+1], s[i+2])
		if g.triples[t/64]&(1<<(t%64)) == 0 {
			return false
		}
	}
	return true
}

// mayMatch reports whether a pattern with this need may match the indexed text. A nil index
// answers true, so a caller without one scans every rule.
func (n need) mayMatch(g *gramIndex) bool {
	if g == nil {
		return true
	}
	for _, group := range n {
		found := false
		for _, s := range group {
			if g.mayContain(s) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

// foldText lower-cases text so two strings a case-insensitive pattern treats as equal fold
// to the same bytes.
func foldText(text string) string {
	return strings.Map(foldRune, text)
}

// foldRune returns the smallest rune in r's case-folding orbit, lower-cased when that is an
// ASCII letter. Using the whole orbit covers the long s and the Kelvin sign, which a
// case-insensitive pattern matches as "s" and "k".
func foldRune(r rune) rune {
	if r < utf8.RuneSelf {
		if 'A' <= r && r <= 'Z' {
			return r + 'a' - 'A'
		}
		return r
	}
	least := r
	for f := unicode.SimpleFold(r); f != r; f = unicode.SimpleFold(f) {
		least = min(least, f)
	}
	if 'A' <= least && least <= 'Z' {
		return least + 'a' - 'A'
	}
	return least
}

// needOf returns what every match of pattern must contain, or nil when nothing is certain.
func needOf(pattern string) need {
	re, err := syntax.Parse(pattern, syntax.Perl)
	if err != nil {
		return nil
	}
	a := analyze(re.Simplify())
	return append(a.need, usable(a.exact)...)
}

// analysis is what is known about the strings one part of a pattern matches.
type analysis struct {
	// exact lists every string the part can match, folded, or is nil when they cannot be
	// listed.
	exact []string
	// need is what every match of the part must contain, beyond exact.
	need need
}

// analyze works out the strings re can match, or failing that the strings a match needs.
func analyze(re *syntax.Regexp) analysis {
	switch re.Op {
	case syntax.OpLiteral:
		return analysis{exact: []string{foldText(string(re.Rune))}}
	case syntax.OpEmptyMatch, syntax.OpBeginLine, syntax.OpEndLine, syntax.OpBeginText,
		syntax.OpEndText, syntax.OpWordBoundary, syntax.OpNoWordBoundary:
		return analysis{exact: []string{""}}
	case syntax.OpCharClass:
		return analysis{exact: classRunes(re.Rune)}
	case syntax.OpCapture:
		return analyze(re.Sub[0])
	case syntax.OpQuest:
		sub := analyze(re.Sub[0])
		if sub.exact == nil {
			return analysis{}
		}
		return analysis{exact: append([]string{""}, sub.exact...)}
	case syntax.OpPlus:
		sub := analyze(re.Sub[0])
		return analysis{need: append(sub.need, usable(sub.exact)...)}
	case syntax.OpConcat:
		return analyzeConcat(re.Sub)
	case syntax.OpAlternate:
		return analyzeAlternate(re.Sub)
	default:
		return analysis{}
	}
}

// analyzeConcat joins the exact strings of neighboring parts for as long as they can be
// listed, and collects a need from each run that ends.
func analyzeConcat(subs []*syntax.Regexp) analysis {
	run := []string{""}
	var needs need
	whole := true
	for _, sub := range subs {
		a := analyze(sub)
		needs = append(needs, a.need...)
		if a.exact != nil && len(run)*len(a.exact) <= maxExact {
			run = cross(run, a.exact)
			continue
		}
		whole = false
		needs = append(needs, usable(run)...)
		run = []string{""}
		if a.exact != nil {
			run = a.exact
		}
	}
	if whole {
		return analysis{exact: run, need: needs}
	}
	return analysis{need: append(needs, usable(run)...)}
}

// analyzeAlternate lists the strings of every branch, or takes one group from each branch
// that cannot be listed. A branch that requires nothing leaves the whole requiring nothing.
func analyzeAlternate(subs []*syntax.Regexp) analysis {
	exact := []string{}
	var group []string
	listed := true
	for _, sub := range subs {
		a := analyze(sub)
		if a.exact != nil {
			exact = append(exact, a.exact...)
			group = append(group, a.exact...)
			continue
		}
		listed = false
		best := longest(a.need)
		if best == nil {
			return analysis{}
		}
		group = append(group, best...)
	}
	if listed {
		return analysis{exact: exact}
	}
	return analysis{need: usable(group)}
}

// cross returns every string of a followed by every string of b.
func cross(a, b []string) []string {
	out := make([]string, 0, len(a)*len(b))
	for _, x := range a {
		for _, y := range b {
			out = append(out, x+y)
		}
	}
	return out
}

// classRunes lists the folded runes of a character class given as range pairs, or returns
// nil when it holds too many to list.
func classRunes(pairs []rune) []string {
	n := 0
	for i := 0; i < len(pairs); i += 2 {
		n += int(pairs[i+1]-pairs[i]) + 1
		if n > maxExact {
			return nil
		}
	}
	seen := make(map[rune]bool, n)
	out := make([]string, 0, n)
	for i := 0; i < len(pairs); i += 2 {
		for r := pairs[i]; r <= pairs[i+1]; r++ {
			if f := foldRune(r); !seen[f] {
				seen[f] = true
				out = append(out, string(f))
			}
		}
	}
	return out
}

// usable returns group as a need when every string in it is long enough to test for. One
// string too short to test makes the whole group prove nothing.
func usable(group []string) need {
	if len(group) == 0 || shortest(group) < minGram {
		return nil
	}
	return need{group}
}

// longest returns the group of n whose shortest string is longest, since a longer string
// rules out more texts.
func longest(n need) []string {
	var best []string
	for _, group := range n {
		if best == nil || shortest(group) > shortest(best) {
			best = group
		}
	}
	return best
}

// shortest returns the length of the shortest string in group.
func shortest(group []string) int {
	least := len(group[0])
	for _, s := range group {
		least = min(least, len(s))
	}
	return least
}
