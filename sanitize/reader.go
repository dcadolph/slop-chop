package sanitize

import "slices"

// maxReadings is how many texts a Reader keeps its reading of. One chop needs the text before it and
// the text after it, and a few more let an undo or a second open note come back for nothing.
const maxReadings = 4

// Reader is a Sanitizer for a caller that asks about the same text more than once. An editor checks
// a note as it is written and then chops that same note, and reading it is most of the work of both.
// A Reader keeps its last few readings, so an answer it has already worked out is given again. It is
// not safe for concurrent use, and callers must not change the findings it returns.
type Reader struct {
	*Sanitizer
	// kept holds the last readings, the newest first.
	kept []reading
	// read is what reads a text that is not kept.
	read func(string) ([]Finding, Score)
}

// reading is what one text says: its findings and its score.
type reading struct {
	// text is the whole text that was read. Nothing less can say that a reading still holds.
	text string
	// findings lists every rule match in text.
	findings []Finding
	// score rates text.
	score Score
}

// NewReader returns a Reader over s.
func NewReader(s *Sanitizer) *Reader {
	return &Reader{Sanitizer: s, read: s.Read}
}

// Read returns what Sanitizer.Read returns.
func (r *Reader) Read(text string) ([]Finding, Score) {
	i := slices.IndexFunc(r.kept, func(k reading) bool { return k.text == text })
	var got reading
	if i >= 0 {
		got = r.kept[i]
		r.kept = slices.Delete(r.kept, i, i+1)
	} else {
		got.text = text
		got.findings, got.score = r.read(text)
	}
	r.kept = slices.Insert(r.kept, 0, got)
	if len(r.kept) > maxReadings {
		r.kept = slices.Delete(r.kept, maxReadings, len(r.kept))
	}
	return got.findings, got.score
}

// Review returns what Sanitizer.Review returns.
func (r *Reader) Review(text string) Review {
	return r.review(text, r.Read)
}

// ReviewBody is Review with every heading left as it is, as KeepHeadings has it.
func (r *Reader) ReviewBody(text string) Review {
	return r.KeepHeadings().review(text, r.Read)
}
