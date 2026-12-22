// Package sanitize is the slop-chop engine: a deterministic pass that finds and removes the
// tells of AI writing and enforces a house style, with no model and no network. It is the same
// engine behind the CLI, the web app, and every other slop-chop surface.
//
// Build a Sanitizer from a Profile and reuse it. Fix returns the cleaned text, Check reports
// the tells without touching the text, and Score rates text from 0 for clean to 100 for heavy
// slop. DefaultProfile targets common tells, and presets and a Voice layer tune it to your own
// style. The engine leaves Markdown code blocks and inline backtick spans untouched.
//
//	s, err := sanitize.New(sanitize.DefaultProfile())
//	if err != nil {
//		log.Fatal(err)
//	}
//	clean, findings := s.Fix("In summary, the plan—which shipped—works; it delivers.")
//	fmt.Println(clean, len(findings))
package sanitize

import (
	"cmp"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"
)

// Sanitizer applies a compiled profile to text. Create one with New and reuse it.
type Sanitizer struct {
	// rules are the compiled rules applied in order.
	rules []Rule
	// allowPhrases matches allow-listed collocations. Its occurrences are protected from
	// every rule, so a term of art like "robust regression" keeps its word even when the
	// bare word is a tell. It is nil when the profile has no multi-word allow entries.
	allowPhrases *regexp.Regexp
	// allowNeed is what every allowPhrases match must contain.
	allowNeed need
	// weights are the profile's score weight overrides, or nil for the defaults. It
	// mirrors Profile.ScoreWeights.
	weights map[string]float64
	// protectQuotes leaves double-quoted spans unedited when set, so a quoted source is not
	// reworded. It mirrors Profile.ProtectQuotes.
	protectQuotes bool
	// length holds the sentence length limits. It mirrors Profile.SentenceLength.
	length SentenceLength
	// stepVoice turns on the passive step rule. It mirrors Profile.StepVoice.
	stepVoice bool
	// allow holds the lower-cased single-word allow entries, or nil when there are none.
	// The rules carry their own copy, and the step voice rule reads this one.
	allow map[string]bool
	// keepHeadings leaves headings unedited when set. KeepHeadings sets it.
	keepHeadings bool
}

// New compiles the profile into a Sanitizer.
func New(p Profile) (*Sanitizer, error) {
	rules, err := p.compile()
	if err != nil {
		return nil, err
	}
	phrases, err := allowPhraseRe(p.Allow)
	if err != nil {
		return nil, err
	}
	var allowNeed need
	if phrases != nil {
		allowNeed = needOf(phrases.String())
	}
	return &Sanitizer{
		rules:         rules,
		allowPhrases:  phrases,
		allowNeed:     allowNeed,
		weights:       p.ScoreWeights,
		protectQuotes: p.ProtectQuotes,
		length:        p.SentenceLength,
		stepVoice:     p.StepVoice,
		allow:         allowSet(p.Allow),
	}, nil
}

// parallelCheckBytes is the input size above which Check scans its rules concurrently.
// Below it, goroutine overhead outweighs the scan and the serial path wins.
const parallelCheckBytes = 1 << 16

// Check reports every rule match in text without changing it. Findings are computed
// against the original text, so their positions are exact, and they come back in text
// order rather than rule order. Structural rules also see a copy with the soft line wraps
// joined, so a tell a hard wrap split across two lines is still reported. On large inputs
// the rules scan concurrently; each rule's scan is read-only, so the only coordination is
// collecting the per-rule findings.
func (s *Sanitizer) Check(text string) []Finding {
	unwrapped := unwrapProse(text)
	grams := newGramIndex(text, unwrapped)
	return s.check(text, unwrapped, grams, s.protectedRanges(text, grams))
}

// check is Check over a text whose unwrapped copy, gram index, and protected ranges are known.
func (s *Sanitizer) check(text, unwrapped string, grams *gramIndex, protected [][2]int) []Finding {
	ranges := func() [][2]int { return protected }
	perRule := make([][]Finding, len(s.rules))
	scan := func(ri int) {
		r := s.rules[ri]
		for _, loc := range r.matches(text, unwrapped, grams, ranges) {
			match := text[loc[0]:loc[1]]
			var repl *string
			if r.rewrite {
				v := r.replacement(text, loc)
				repl = &v
			}
			perRule[ri] = append(perRule[ri], Finding{
				Rule:        r.findingName(match),
				Match:       match,
				Replacement: repl,
				Offset:      loc[0],
				order:       ri,
			})
		}
	}
	if len(text) >= parallelCheckBytes {
		sem := make(chan struct{}, runtime.GOMAXPROCS(0))
		var wg sync.WaitGroup
		for ri := range s.rules {
			sem <- struct{}{}
			wg.Add(1)
			go func(ri int) {
				defer wg.Done()
				defer func() { <-sem }()
				scan(ri)
			}(ri)
		}
		wg.Wait()
	} else {
		for ri := range s.rules {
			scan(ri)
		}
	}
	var findings []Finding
	for _, fs := range perRule {
		findings = append(findings, fs...)
	}
	findings = append(findings, anaphoraFindings(text, protected)...)
	findings = append(findings, shapeFindings(text, protected)...)
	findings = append(findings, landingFindings(text, protected)...)
	findings = append(findings, polyptotonFindings(text, protected)...)
	findings = append(findings, drumbeatFindings(text, protected)...)
	findings = append(findings, lengthFindings(text, s.length)...)
	if s.stepVoice {
		findings = append(findings, stepVoiceFindings(text, protected, s.allow)...)
	}
	slices.SortFunc(findings, func(a, b Finding) int {
		return cmp.Or(cmp.Compare(a.Offset, b.Offset), cmp.Compare(a.Rule, b.Rule))
	})
	assignLineCol(text, findings)
	return dedupeFindings(findings)
}

// dedupeFindings collapses findings that mark the same text at the same offset, which
// happens when more than one rule matches one word. It keeps the finding Fix would act on,
// so the report never contradicts the output. Findings arrive sorted by offset, so every
// candidate duplicate sits in the run of findings sharing an offset; the whole run is
// checked, since a third rule sorting between two duplicates must not hide them from
// each other. A sentence length or step voice finding is never a duplicate of another
// rule's finding, since it marks text for a different reason, and folding the two would let
// the weightless finding hide a weighted tell.
func dedupeFindings(findings []Finding) []Finding {
	out := findings[:0]
	for _, f := range findings {
		dup := false
		for j := len(out) - 1; j >= 0 && out[j].Offset == f.Offset; j-- {
			if flagClass(out[j].Rule) != flagClass(f.Rule) {
				continue
			}
			if strings.EqualFold(out[j].Match, f.Match) {
				if preferFinding(f, out[j]) {
					out[j] = f
				}
				dup = true
				break
			}
		}
		if !dup {
			out = append(out, f)
		}
	}
	return out
}

// preferFinding reports whether cand should replace kept when both mark the same span. A
// rewrite beats a bare flag, since a flag leaves the span for the rewrite to change, so the
// report should show the fix. Between two rewrites the earlier rule wins, because Fix runs
// rules in order and the first to change a span is the change the output keeps: reporting a
// later rule's replacement would name a swap that never happened.
func preferFinding(cand, kept Finding) bool {
	if candRewrite, keptRewrite := cand.Replacement != nil, kept.Replacement != nil; candRewrite != keptRewrite {
		return candRewrite
	} else if candRewrite {
		return cand.order < kept.order
	}
	return false
}

// Fix returns the cleaned text along with the findings from the original. Rules that
// only flag are reported but leave the text unchanged. Findings carry positions against
// the original text, so they are gathered before the rewriting starts.
//
// The order is tidy, then content swaps once, then tidy again. The leading tidy normalizes
// spacing first, so a swap keyed on a single space still fires when the input had a run of
// them. The content swaps then apply exactly once, which is what keeps a self-referential
// swap like "use" to "make use of" from feeding on its own output. The trailing tidy cleans
// up after the swaps, which is also where article agreement is repaired once a swap has
// flipped a leading sound. Because the swaps run once between two idempotent tidy passes,
// Fix is idempotent on any profile whose swaps do not rewrite their own output.
func (s *Sanitizer) Fix(text string) (string, []Finding) {
	findings := s.Check(text)
	out := s.tidyFixpoint(text)
	out = s.applyContentSwaps(out)
	out = s.tidyFixpoint(out)
	return out, findings
}

// applyContentSwaps runs every content rewrite once, in order: character and phrase
// swaps, spelling, word replacement, deletions, and regex swaps. One pass is deliberate.
// Re-running these would let a swap whose replacement contains its own trigger, such as
// "use" to "make use of", match its own output and grow without bound, and would let a
// chain like "a" to "b" and "b" to "c" carry "a" all the way to "c". Each match is swapped
// exactly once. Offsets shift as text changes, so protected ranges are recomputed after
// any rule that edited the text.
func (s *Sanitizer) applyContentSwaps(text string) string {
	return s.applyRules(text, false)
}

// tidyFixpoint runs the punctuation and spacing cleanup rules until the text stops
// changing, so a later rule that alters an earlier rule's input, like space-before-punct
// trimming a space the semicolon split had left, cannot leave the output half done. Each
// tidy rule is idempotent on its own, so the loop settles quickly; it is capped anyway so
// it always terminates.
func (s *Sanitizer) tidyFixpoint(text string) string {
	const maxPasses = 10
	out := text
	for range maxPasses {
		next := s.applyTidy(out)
		if next == out {
			break
		}
		out = next
	}
	return out
}

// applyTidy runs every tidy rule once, in order. Each rewrite shifts offsets, so the
// protected ranges are recomputed after any rule that changed the text.
func (s *Sanitizer) applyTidy(text string) string {
	return s.applyRules(text, true)
}

// applyRules runs the tidy rules, or the content rules, once each and in order. The gram index
// and the protected ranges describe one version of the text, so both are dropped when a rule
// changes it, and rebuilt only when a later rule asks.
func (s *Sanitizer) applyRules(text string, tidy bool) string {
	out := text
	grams := newGramIndex(out)
	protected := sync.OnceValue(func() [][2]int { return s.fixRanges(out, grams) })
	for _, r := range s.rules {
		if !r.rewrite || r.tidy != tidy {
			continue
		}
		next := r.apply(out, grams, protected)
		if next != out {
			out = next
			grams = newGramIndex(out)
			protected = sync.OnceValue(func() [][2]int { return s.fixRanges(out, grams) })
		}
	}
	return out
}

// fixRanges returns every byte range a rewrite must not touch: the protected ranges, and the
// headings when the sanitizer keeps them.
func (s *Sanitizer) fixRanges(text string, grams *gramIndex) [][2]int {
	ranges := s.protectedRanges(text, grams)
	if s.keepHeadings {
		ranges = mergeRanges(append(ranges, headingRanges(text)...))
	}
	return ranges
}

// protectedRanges returns every byte range the rules must not touch: code, Markdown
// structure, ignore lines, and any allow-listed collocation, merged so overlapsAny can rely
// on the order. The gram index must describe text.
func (s *Sanitizer) protectedRanges(text string, grams *gramIndex) [][2]int {
	ranges := skipRanges(text)
	extra := false
	if s.allowPhrases != nil && s.allowNeed.mayMatch(grams) {
		for _, loc := range s.allowPhrases.FindAllStringIndex(text, -1) {
			ranges = append(ranges, [2]int{loc[0], loc[1]})
		}
		extra = true
	}
	if s.protectQuotes {
		ranges = append(ranges, quoteRanges(text)...)
		extra = true
	}
	if extra {
		ranges = mergeRanges(ranges)
	}
	return ranges
}

// assignLineCol fills the one-based Line and rune Col of each finding in a single forward
// pass over text. The findings must already be sorted by offset. Walking one cursor keeps
// the pass linear, where computing each position by rescanning from its line start turns
// quadratic on a long line packed with findings, such as a minified file.
func assignLineCol(text string, findings []Finding) {
	pos, line, col := 0, 1, 1
	for i := range findings {
		for pos < findings[i].Offset {
			if text[pos] == '\n' {
				line, col, pos = line+1, 1, pos+1
				continue
			}
			_, n := utf8.DecodeRuneInString(text[pos:])
			pos, col = pos+n, col+1
		}
		findings[i].Line, findings[i].Col = line, col
	}
}
