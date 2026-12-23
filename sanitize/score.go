package sanitize

import (
	"math"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

// ScoringVersion is the revision of the scoring rules. It rises whenever a change can move
// the score of unchanged text under an unchanged profile: a signal, a weight, a threshold,
// or a rule that carries weight. A CI gate set on a score holds only while this number
// stays the same. docs/SCORING.md lists what moved at each revision, and the contract test
// in this package fails when scores move without a bump.
const ScoringVersion = 4

// Score is a lint result: how densely a text carries the patterns the active profile
// lists, from 0 for none to 100 for saturated. It is not a reading on who wrote the text
// and cannot be turned into one, since the same patterns appear in writing people produce
// on purpose. What it measures is compliance with a named ruleset, which is why a profile
// that lists different patterns yields a different number for the same prose.
//
// It sums named signals: the weighted density of rule tells and how
// hedge-heavy the register is. Typography normalization and house-style cleanups are
// reported as findings but carry no score weight, so a professionally typeset human page
// never reads as slop for its curly quotes. Repeats of one rule count with halving
// weight, so a poet's em-dashes or a writer's pet word read as a habit, while the same
// density spread across distinct tells reads as a machine.
//
// A text of 300 words or more is scored in windows of about 200, and the value and its
// signals are the means of the windows, weighted by their words. A long text is then rated
// like a short one: a tell repeated on every page does not fade as the word count grows,
// and a clean text does not climb because it is long.
type Score struct {
	// Value is the 0 to 100 lint score, the capped sum of the signals below. For a long
	// text it is the mean over the windows.
	Value int `json:"value"`
	// ScoringVersion is the revision of the scoring rules that produced Value. Two scores
	// compare only when it matches, since a revision exists to say that numbers moved.
	ScoringVersion int `json:"scoringVersion"`
	// Tells is the number of rule findings in the text.
	Tells int `json:"tells"`
	// Words is the word count the densities are measured against.
	Words int `json:"words"`
	// Sentences is how many sentences the prose holds. It decides whether the rhythm
	// signals have enough text to say anything, and a caller assembling a corpus needs
	// it: a signal that needs six sentences cannot be measured on two-sentence passages.
	Sentences int `json:"sentences"`
	// TellsPer100 is tells per hundred words, the density the score leans on.
	TellsPer100 float64 `json:"tellsPer100"`
	// CadenceCV is the coefficient of variation of sentence length. It was reported and
	// left unweighted for a long time on the reasoning that modern model prose varies its
	// rhythm on purpose. A run across five model families measured the machine half far
	// flatter than the human half, but that run used the evaluation corpus and then tuned
	// against it, so the size of the gap is a training number and not evidence. See the
	// burn notice in evaldata/README.md. It is -1 when there are too few sentences to judge.
	CadenceCV float64 `json:"cadenceCv"`
	// Punchiness is the share of sentences sitting in a run of three or more short ones
	// in a row, the drumbeat of prose where every sentence lands. It reads a different
	// thing from CadenceCV, which measures spread rather than runs, and it carries no
	// score weight for the same reason: a writer is allowed to land a paragraph. It is
	// -1 when there are too few sentences to judge.
	Punchiness float64 `json:"punchiness"`
	// Density is the points weighted tell density added to Value. A structural tell
	// counts double, since a stock sentence shape is stronger evidence than one word,
	// and typography swaps count nothing.
	Density int `json:"density"`
	// Hedging is the points a hedge-heavy register added to Value.
	Hedging int `json:"hedging"`
	// Weighing is the points the weighing register added to Value: every side presented
	// and nothing chosen, read from the density of balance-and-defer connectors.
	Weighing int `json:"weighing"`
	// Cadence is the points a flat rhythm added to Value. Unlike a tell it cannot be
	// swapped away, since escaping it means rewriting the sentences rather than looking
	// up synonyms, and the attack harness measures that immunity directly. How well it
	// separates machine prose from human prose is a different question and is currently
	// unmeasured: the run that set this weight is the run that burned the corpus.
	Cadence int `json:"cadence"`
	// Evidence is the points accumulated weighted tells added to Value. Density is a rate,
	// so the same evidence spread across four hundred words reads thinner than across
	// twenty, and a long document can carry a dozen tells and still score clean. This is
	// the part a rate throws away. It is capped low, since a count on its own is weaker
	// evidence than a count against a length.
	Evidence int `json:"evidence"`
	// Drumbeat is the points the landing habit added to Value: short sentences snapping
	// shut on a bare pronoun and a copula, over and over. Like hedging it is a register
	// rather than a tell, so it is scored by rate and not by the single instance, which
	// every writer is entitled to.
	Drumbeat int `json:"drumbeat"`
	// Tails is the points the participle tail habit added to Value: sentence after sentence
	// closing on a comma and an -ing clause. Like hedging it is a register, scored by rate,
	// and the first tail is free.
	Tails int `json:"tails"`
	// Clauses is the points the clause habit added to Value: a comma in nearly every
	// sentence, the register that qualifies everything and states nothing flat. It is
	// scored by share rather than by the sentence, since any one qualified sentence is
	// ordinary writing, and it needs six prose sentences before it counts. It is the one
	// signal read over the whole text: a share taken over the ten sentences of a window
	// swings past the line by chance, so every window gets the points of the full text.
	Clauses int `json:"clauses"`
	// Worst is the window that scores highest, or nil when the text is a single window. A
	// mean can hide one bad page in a long clean text, and this is where it shows.
	Worst *WorstWindow `json:"worst,omitempty"`
}

// WorstWindow locates the highest scoring window of a long text.
type WorstWindow struct {
	// Value is the score of the window by itself.
	Value int `json:"value"`
	// Offset is the byte offset where the window starts.
	Offset int `json:"offset"`
	// Length is the length of the window in bytes.
	Length int `json:"length"`
	// Words is the word count of the window, with code blanked.
	Words int `json:"words"`
	// Band is the range Value falls in.
	Band Band `json:"band"`
}

// signals are the points each part of a score adds, before rounding.
type signals struct {
	// value is the capped sum of the others.
	value float64
	// The rest are the points named by the fields of Score.
	density, hedging, weighing, drumbeat, tails, clauses, cadence, evidence float64
}

// add adds o to g, scaled by weight.
func (g *signals) add(o signals, weight float64) {
	g.value += o.value * weight
	g.density += o.density * weight
	g.hedging += o.hedging * weight
	g.weighing += o.weighing * weight
	g.drumbeat += o.drumbeat * weight
	g.tails += o.tails * weight
	g.clauses += o.clauses * weight
	g.cadence += o.cadence * weight
	g.evidence += o.evidence * weight
}

// sentenceSplit breaks text on sentence-ending punctuation to measure cadence.
//
//nolint:gochecknoglobals // Compiled once, never modified.
var sentenceSplit = regexp.MustCompile(`[.!?]+`)

// hedges are the noncommittal qualifiers whose density marks the AI register.
//
//nolint:gochecknoglobals // Immutable set.
var hedges = map[string]bool{
	"may": true, "might": true, "could": true, "possibly": true, "perhaps": true,
	"arguably": true, "generally": true, "potentially": true, "somewhat": true,
	"seemingly": true, "presumably": true, "conceivably": true, "relatively": true,
	"likely": true, "roughly": true, "fairly": true, "probably": true,
	"apparently": true, "seems": true, "appears": true, "plausibly": true,
	"tends": true,
}

// tidyRuleNames are the cleanup rules whose findings are house style, not evidence of
// machine writing, so they carry no score weight.
//
//nolint:gochecknoglobals // Immutable set.
var tidyRuleNames = map[string]bool{
	"semicolon": true, "orphan-comma": true, "space-before-punct": true,
	"comma-before-stop": true, "comma-run": true, "double-space": true, "article": true,
}

// TidyRule reports whether name is a punctuation or spacing cleanup rule rather than an
// AI tell. Callers scanning code comments use it to drop findings that only make sense
// in prose the tool is allowed to rewrite.
func TidyRule(name string) bool {
	return tidyRuleNames[name]
}

// weightedChars are the character swaps that still count toward the score: the em-dash,
// the model tell itself, and the invisible characters that smuggle words past a word
// list. Every other character swap is typography normalization, evidence of typesetting
// rather than of a model, and counts nothing.
//
//nolint:gochecknoglobals // Immutable set.
var weightedChars = map[string]bool{
	"char:—":      true,
	"char:\u200b": true,
	"char:\u2060": true,
	"char:\ufeff": true,
	"char:\u00ad": true,
}

// weighers are the balance-and-defer connectors of the weighing register: prose that
// presents every side and lands nowhere. A couple are ordinary in argument; a density of
// them is the assistant's on-the-one-hand voice.
//
//nolint:gochecknoglobals // Immutable lookup.
var weighers = []string{
	"on the one hand", "on the other hand", "at the same time", "cuts both ways",
	"is another consideration", "is worth considering", "matters as well",
	"on balance", "in the end", "on the benefits side", "on the costs side",
	"worth weighing", "trade-offs to consider",
}

// countWeighers counts weighing connectors in text, case-insensitively.
func countWeighers(text string) int {
	lower := strings.ToLower(text)
	n := 0
	for _, w := range weighers {
		n += strings.Count(lower, w)
	}
	return n
}

// Score rates text from 0 to 100 by weighted tell density and hedge density.
func (s *Sanitizer) Score(text string) Score {
	return s.scoreFindings(text, s.Check(text))
}

// scoreFindings rates text from the findings a check of it already returned. Each finding
// counts in the window that holds its start.
func (s *Sanitizer) scoreFindings(text string, findings []Finding) Score {
	// Measure the densities against prose only. Code is blanked so a large fenced block
	// cannot dilute the word count the signals are weighed against.
	prose := maskCode(text)
	parts := windows(text, prose)
	total := 0
	held := make([][]Finding, len(parts))
	for _, w := range parts {
		total += w.words
	}
	for _, f := range findings {
		i := sort.Search(len(parts)-1, func(i int) bool { return f.Offset < parts[i].end })
		held[i] = append(held[i], f)
	}
	// A comma in nearly every sentence is the register that never states anything flat.
	// Half of human sentences carry one; three quarters of machine sentences do. The share
	// adds up to eight points once it clears the human ninetieth percentile, and like the
	// rhythm penalty it is out of a thesaurus's reach, since it reads punctuation. A share
	// is too jumpy over the few sentences of one window, so it is read once over the whole
	// text and every window carries the same points.
	clauses := clausePoints(text)
	var mean signals
	var worst *WorstWindow
	for i, w := range parts {
		got := s.measure(text[w.start:w.end], prose[w.start:w.end], w.words, clauses, held[i])
		if len(parts) == 1 {
			mean = got
			break
		}
		mean.add(got, float64(w.words)/float64(total))
		if v := int(math.Round(got.value)); worst == nil || v > worst.Value {
			worst = &WorstWindow{Value: v, Offset: w.start, Length: w.end - w.start, Words: w.words, Band: BandOf(v)}
		}
	}
	return Score{
		Value:          int(math.Round(mean.value)),
		ScoringVersion: ScoringVersion,
		Tells:          len(findings),
		Words:          total,
		Sentences:      len(sentenceLengths(prose)),
		TellsPer100:    math.Round(per100(len(findings), total)*100) / 100,
		CadenceCV:      cadenceReport(cadenceCV(prose)),
		Punchiness:     cadenceReport(punchiness(prose)),
		Density:        int(math.Round(mean.density)),
		Hedging:        int(math.Round(mean.hedging)),
		Weighing:       int(math.Round(mean.weighing)),
		Drumbeat:       int(math.Round(mean.drumbeat)),
		Tails:          int(math.Round(mean.tails)),
		Clauses:        int(math.Round(mean.clauses)),
		Cadence:        int(math.Round(mean.cadence)),
		Evidence:       int(math.Round(mean.evidence)),
		Worst:          worst,
	}
}

// measure weighs the signals of one window. prose is text with its code blanked, words is
// the number of words in it, and clauses is the points the clause habit of the full text adds.
func (s *Sanitizer) measure(text, prose string, words int, clauses float64, findings []Finding) signals {
	weighted := s.weightTells(findings)

	// Weighted tell density is the main signal. Each weighted tell per hundred words adds
	// eight points, capped so a dense page saturates near eighty.
	density := 0.0
	if words > 0 {
		density = math.Min(80, weighted/float64(words)*100*8)
	}

	// A hedge-heavy register, the noncommittal "may generally" voice, is a structural tell a
	// word list misses. Hedge density adds up to ten points.
	hedging := math.Min(10, per100(countHedges(prose), words)*2.5)

	// The weighing register, every side presented and nothing chosen, is the polished
	// assistant voice that carries no lexical tells at all. Its connector density adds
	// up to eight points, and one connector is free, since a single "on the other hand"
	// is ordinary argument.
	weighing := 0.0
	if w := countWeighers(prose); w > 1 {
		weighing = math.Min(8, per100(w, words)*4)
	}

	// The landing drumbeat, every point snapped shut on "that's X", is the assistant
	// agreeing with itself in rhythm. It carries no lexical tell at all, so density
	// cannot see it, and one landing is a writer doing their job. Its rate adds up to
	// twelve points once the habit clears both of its floors.
	drumbeat := 0.0
	if spans, rate := drumbeatRate(text); drumbeatSustained(spans, rate) {
		drumbeat = math.Min(12, rate*2.5)
	}

	// Sentence after sentence closing on a comma and an -ing clause is the model register's
	// way of adding a consequence. One is ordinary writing. The habit adds up to ten points.
	tails := tailPoints(text)

	// A rhythm that never varies is one signal here a thesaurus cannot touch. The
	// penalty scales with how flat the cadence is rather than switching on at a line, so
	// prose near the boundary is nudged rather than condemned, and it is capped low enough
	// that it can move a verdict only for text already carrying other evidence. Measured
	// on 311 human passages, 31 percent of which take some penalty: none crossed the
	// reads-clean line that was not already over it.
	sentences := len(sentenceLengths(prose))
	cadence := 0.0
	if cv := cadenceCV(prose); cv >= 0 && cv < cadenceFlatBelow && sentences >= cadenceMinSentences {
		cadence = cadenceMaxPoints * (cadenceFlatBelow - cv) / cadenceFlatBelow
	}

	// Total weighted evidence is what density cannot see. A README that runs a thousand
	// words and trips eight weighted rules is carrying more evidence than a sentence that
	// trips two, and a rate says the opposite. On the development half of the long-form
	// corpus, human documents accumulate a median of one weighted tell and machine
	// documents four, which is the separation this reads. The cap keeps accumulation from
	// carrying a verdict by itself.
	evidence := math.Min(evidenceMaxPoints, weighted*evidencePerTell)

	// A very short text with one weak tell cannot carry a verdict: a lone em-dash in a
	// seven-word message is not an eighty. Density scales down below twenty-five words
	// when the evidence is a single ordinary tell. Stronger evidence, a structural
	// shape or several tells, keeps its score even in a short chat reply.
	if words < 25 && weighted < 2 {
		density *= float64(words) / 25
	}

	return signals{
		value:    math.Min(100, density+hedging+weighing+drumbeat+tails+clauses+cadence+evidence),
		density:  density,
		hedging:  hedging,
		weighing: weighing,
		drumbeat: drumbeat,
		tails:    tails,
		clauses:  clauses,
		cadence:  cadence,
		evidence: evidence,
	}
}

// weightTells sums the score weight of every finding of one window. Structural findings
// whose spans overlap count once, so two patterns firing on the same sentence do not double
// up. A rule firing again counts half of its previous occurrence: machine writing shows many
// different tells, so the twelfth em-dash in a poem or a writer's one pet buzzword
// repeated is weak evidence, while the same total from distinct tells keeps full weight. The
// halving starts over in the next window, so a habit kept up for pages does not fade out.
func (s *Sanitizer) weightTells(findings []Finding) float64 {
	total := 0.0
	structStart, structEnd := -1, -1
	countedStart := -1
	seen := make(map[string]float64, len(findings))
	for _, f := range findings {
		start, end := f.Offset, f.Offset+len(f.Match)
		// Two rules firing from the same offset are one tell read twice: "needless to
		// say" trips a phrase rule and a structural rule on the same breath. A finding
		// merely inside a wider span is different evidence and still counts.
		if start == countedStart {
			continue
		}
		if strings.HasPrefix(f.Rule, "structural:") {
			if structStart >= 0 && start < structEnd {
				if end > structEnd {
					structEnd = end
				}
				continue
			}
			structStart, structEnd = start, end
		}
		w := s.tellWeight(f.Rule)
		if prev, ok := seen[f.Rule]; ok {
			w = prev / 2
		}
		seen[f.Rule] = w
		total += w
		if w > 0 {
			countedStart = start
		}
	}
	return total
}

// Weight returns the score weight one finding of the named rule carries under this
// profile, before Score discounts repeats and overlapping structural spans. A rule with no
// weight is house style or typography rather than evidence of machine writing.
func (s *Sanitizer) Weight(rule string) float64 {
	return s.tellWeight(rule)
}

// tellWeight resolves the score weight for one finding by its rule name. An exact entry
// in the profile's scoreWeights wins, then the rule's class, then the built-in default:
// structural tells count double, since a stock sentence shape is stronger evidence than
// one word, typography swaps, house-style cleanups, sentence length, and step voice count
// nothing, and everything else counts one.
func (s *Sanitizer) tellWeight(rule string) float64 {
	if w, ok := s.weights[rule]; ok {
		return w
	}
	if class, ok := ruleClass(rule); ok {
		if w, ok := s.weights[class]; ok {
			return w
		}
	}
	return defaultTellWeight(rule)
}

// ruleClass returns the class a rule name belongs to for weight lookup: the part before
// the colon, or "tidy" for the colonless cleanup rules.
func ruleClass(rule string) (string, bool) {
	if class, _, ok := strings.Cut(rule, ":"); ok {
		return class, true
	}
	if tidyRuleNames[rule] {
		return "tidy", true
	}
	return "", false
}

// defaultTellWeight returns the built-in score weight for a rule name.
func defaultTellWeight(rule string) float64 {
	switch {
	case strings.HasPrefix(rule, "structural:"):
		return 2
	case strings.HasPrefix(rule, "char:"):
		if weightedChars[rule] {
			return 1
		}
		return 0
	case tidyRuleNames[rule], lengthRule(rule), voiceRule(rule):
		return 0
	}
	return 1
}

// per100 returns n per hundred of d, or 0 when d is zero.
func per100(n, d int) float64 {
	if d == 0 {
		return 0
	}
	return float64(n) / float64(d) * 100
}

// countHedges counts hedge words in text, matched case-insensitively on word boundaries.
// An all-caps word is skipped: MAY and SHOULD in a spec are RFC 2119 normative keywords,
// the opposite of hedging.
func countHedges(text string) int {
	n := 0
	for _, w := range strings.FieldsFunc(text, func(r rune) bool { return !unicode.IsLetter(r) }) {
		if len(w) > 1 && w == strings.ToUpper(w) {
			continue
		}
		if hedges[strings.ToLower(w)] {
			n++
		}
	}
	return n
}

// cadenceReport rounds a measured coefficient of variation for the score report, and passes
// the -1 too-few-sentences sentinel through unrounded, so a flat, measured 0 stays distinct
// from "not enough sentences to judge" instead of both surfacing as 0.
func cadenceReport(cv float64) float64 {
	if cv < 0 {
		return -1
	}
	return math.Round(cv*1000) / 1000
}

// cadenceFlatBelow is the coefficient of variation under which a rhythm reads as flat,
// and cadenceMaxPoints is the most a completely flat one can add. The threshold sits above
// the human median of 0.59 by design: the penalty is meant to be a gradient, not a cliff.
// The cap is deliberately short of what the corpus would allow, which keeps seven points
// of headroom under the reads-clean line at the ninety-ninth percentile of human prose.
const (
	// evidenceMaxPoints caps what accumulated evidence can add on its own. A count with no
	// length behind it is the weaker half of the argument, so it is held below what would
	// reach a verdict unaccompanied.
	evidenceMaxPoints = 15
	// evidencePerTell is what one weighted tell adds to the evidence component. The value
	// was read off a flat region rather than a peak: every multiplier between 1.5 and 3
	// recovers between 46 and 51 percent of long machine prose at the same cost of one
	// human document in forty-two, so the exact number is not carrying the result.
	evidencePerTell = 2

	cadenceFlatBelow = 0.55
	cadenceMaxPoints = 15
	// cadenceMinSentences is how many sentences the penalty needs before it will act. A
	// coefficient of variation over three sentences is noise, and three short even ones
	// are a note rather than a document: "He fixed the leak in twenty minutes. Turned out
	// a washer had cracked. Cheap part, easy swap, no drama." reads flat because it is
	// brief, not because a machine wrote it.
	cadenceMinSentences = 6
)

// punchMaxWords is the longest sentence that still reads as a landing, and punchMinRun is
// how many have to fall in a row before the landings read as a drumbeat.
const (
	punchMaxWords = 8
	punchMinRun   = 3
)

// punchiness returns the share of sentences that sit in a run of punchMinRun or more short
// sentences in a row, or -1 when there are too few sentences to judge. Where cadenceCV
// measures how far sentence lengths spread, this measures whether the short ones cluster:
// a page of alternating long and short sentences and a page that lands five in a row can
// share a coefficient of variation and read nothing alike.
func punchiness(text string) float64 {
	lengths := sentenceLengths(text)
	if len(lengths) < punchMinRun {
		return -1
	}
	inRuns, run := 0, 0
	for _, n := range lengths {
		if n <= punchMaxWords {
			run++
			continue
		}
		if run >= punchMinRun {
			inRuns += run
		}
		run = 0
	}
	if run >= punchMinRun {
		inRuns += run
	}
	return float64(inRuns) / float64(len(lengths))
}

// sentenceLengths returns the word count of each sentence in text, skipping the empty
// spans punctuation leaves behind.
func sentenceLengths(text string) []float64 {
	var lengths []float64
	for _, sentence := range sentenceSplit.Split(text, -1) {
		if n := len(strings.Fields(sentence)); n > 0 {
			lengths = append(lengths, float64(n))
		}
	}
	return lengths
}

// cadenceCV returns the coefficient of variation of sentence length in words, or -1 when
// there are too few sentences to judge a rhythm. A returned 0 is a real reading: every
// sentence is the same length, the flattest cadence there is, distinct from the -1 sentinel.
func cadenceCV(text string) float64 {
	lengths := sentenceLengths(text)
	if len(lengths) < 3 {
		return -1
	}
	var sum float64
	for _, n := range lengths {
		sum += n
	}
	mean := sum / float64(len(lengths))
	if mean == 0 {
		return -1
	}
	var variance float64
	for _, n := range lengths {
		variance += (n - mean) * (n - mean)
	}
	variance /= float64(len(lengths))
	return math.Sqrt(variance) / mean
}
