package sanitize

// Review is one full pass over a text: what was found, the cleaned text, what is left, and the
// score on each side.
type Review struct {
	// Output is the cleaned text.
	Output string
	// Findings lists every rule match in the original text.
	Findings []Finding
	// Remaining lists every rule match in Output, the tells left for the author.
	Remaining []Finding
	// Score rates the original text.
	Score Score
	// ScoreAfter rates Output.
	ScoreAfter Score
}

// Review fixes text and scores both sides. It returns what Fix, Score, and Check return when
// called in turn, and checks each side once rather than twice.
func (s *Sanitizer) Review(text string) Review {
	return s.review(text, s.Read)
}

// review is Review with read as what checks and scores a text.
func (s *Sanitizer) review(text string, read func(string) ([]Finding, Score)) Review {
	r := Review{Output: s.rewrite(text)}
	r.Findings, r.Score = read(text)
	r.Remaining, r.ScoreAfter = r.Findings, r.Score
	if r.Output != text {
		r.Remaining, r.ScoreAfter = read(r.Output)
	}
	return r
}

// Read checks text and scores it in one pass, returning what Check and Score return when called
// in turn.
func (s *Sanitizer) Read(text string) ([]Finding, Score) {
	findings := s.Check(text)
	return findings, s.scoreFindings(text, findings)
}

// Rescore rates text again with only the kept findings of a check, for a writer who chose to ignore
// the others. was is the score with all of them. Where two tells start at the same place only the
// first counts, so leaving that one out can let a heavier one in. Ignoring a tell must never raise
// a score, so the value stays at or below what it was.
func (s *Sanitizer) Rescore(text string, was Score, kept []Finding) Score {
	now := s.scoreFindings(text, kept)
	now.Value = min(now.Value, was.Value)
	if now.Worst != nil && was.Worst != nil {
		now.Worst.Value = min(now.Worst.Value, was.Worst.Value)
		now.Worst.Band = BandOf(now.Worst.Value)
	}
	return now
}
