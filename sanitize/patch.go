package sanitize

import "strings"

// Patch replaces one stretch of a text.
type Patch struct {
	// Offset is the byte offset where the stretch starts.
	Offset int
	// Was is the text of the stretch.
	Was string
	// Text is what goes in its place.
	Text string
}

// maxPatchPasses bounds the cleanup after one swap. Each pass settles what the last one left, and
// a swap touches too little text to need more.
const maxPatchPasses = 4

// PatchFor returns the change that fixes one finding of text and nothing else, or false when the
// rule only flags. It covers the swap and the cleanup the swap itself calls for, such as "a robust"
// to "an open" or the space a cut leaves behind. Cleanup the text already needed is left alone,
// since it is a finding of its own.
func (s *Sanitizer) PatchFor(text string, f Finding) (Patch, bool) {
	if f.Replacement == nil {
		return Patch{}, false
	}
	// The cleanup rules never cross a line, so the lines the match sits on are all they need.
	lo := strings.LastIndexByte(text[:f.Offset], '\n') + 1
	hi := len(text)
	if n := strings.IndexByte(text[f.Offset+len(f.Match):], '\n'); n >= 0 {
		hi = f.Offset + len(f.Match) + n
	}
	was := text[lo:hi]
	start := f.Offset - lo
	end := start + len(*f.Replacement)
	out := was[:start] + *f.Replacement + was[start+len(f.Match):]

	known := make(map[tidySpot]bool)
	for ri, r := range s.rules {
		if !r.tidy || r.Name == "article" {
			continue
		}
		for _, loc := range r.localMatches(was) {
			known[spotOf(ri, loc, start, len(was))] = true
		}
	}
	for range maxPatchPasses {
		settled := true
		for ri, r := range s.rules {
			if !r.tidy {
				continue
			}
			for _, loc := range r.localMatches(out) {
				if loc[1] < start || loc[0] > end || known[spotOf(ri, loc, start, len(out))] {
					continue
				}
				repl := r.replacement(out, loc)
				size := len(out)
				out = out[:loc[0]] + repl + out[loc[1]:]
				start, end = min(start, loc[0]), max(end, loc[1])+len(out)-size
				settled = false
				break
			}
		}
		if settled {
			break
		}
	}
	return Patch{Offset: lo + start, Was: was[start : len(was)-(len(out)-end)], Text: out[start:end]}, true
}

// tidySpot names one match of a cleanup rule in a way that holds while the text between the two
// ends of its line changes.
type tidySpot struct {
	// rule is the index of the rule.
	rule int
	// fromEnd reports that at counts back from the end of the line rather than from its start.
	fromEnd bool
	// at is the distance.
	at int
}

// spotOf returns the spot of a match, counted from the end of the text it is nearer to: the
// start for a match before the swap at offset swap, and the end for the rest.
func spotOf(rule int, loc []int, swap, size int) tidySpot {
	if loc[0] < swap {
		return tidySpot{rule: rule, at: loc[0]}
	}
	return tidySpot{rule: rule, fromEnd: true, at: size - loc[0]}
}

// localMatches returns the matches the rule keeps in a short text known to be prose.
func (r Rule) localMatches(text string) [][]int {
	var kept [][]int
	for _, loc := range r.re.FindAllStringSubmatchIndex(text, -1) {
		if (r.keep == nil || r.keep(text, loc[0], loc[1])) && !r.allow[strings.ToLower(text[loc[0]:loc[1]])] {
			kept = append(kept, loc)
		}
	}
	return kept
}

// CheckRange reports what Check finds in the bytes [from, to) of text read by themselves, with
// offsets into text. The whole text still decides what is code, front matter, or a link, so an
// editor can re-read one paragraph of a long note at once.
func (s *Sanitizer) CheckRange(text string, from, to int) []Finding {
	var protected [][2]int
	for _, r := range s.protectedRanges(text, newGramIndex(text)) {
		if r[0] < to && r[1] > from {
			protected = append(protected, [2]int{max(r[0], from) - from, min(r[1], to) - from})
		}
	}
	part := text[from:to]
	unwrapped := unwrapProse(part)
	findings := s.check(part, unwrapped, newGramIndex(part, unwrapped), protected)
	for i := range findings {
		findings[i].Offset += from
	}
	assignLineCol(text, findings)
	return findings
}
