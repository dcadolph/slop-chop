package sanitize

import (
	"regexp"
	"strings"
)

// A heading is an address as well as prose. Other notes, published pages, and tables of contents
// link to it by its text, so rewording one can break a link the engine cannot see.

//nolint:gochecknoglobals // Compiled once, never modified.
var (
	// atxHeadingRe matches a "# Title" line, inside a quote or a list item too.
	atxHeadingRe = regexp.MustCompile(`^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*#{1,6}(?:[ \t]|$)`)
	// underlineRe matches the line of "=" or "-" that makes the paragraph above it a heading.
	underlineRe = regexp.MustCompile(`^(?:=+|-+)[ \t]*$`)
	// blockStartRe matches a line that opens a list item, a table row, or a rule. A line of
	// dashes under one of these is a thematic break and makes no heading.
	blockStartRe = regexp.MustCompile(`^(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|\||(?:[-*_][ \t]*){3,}$)`)
)

// headingRanges returns the byte range of each heading in text, sorted and disjoint. A "# Title"
// heading is its line. A heading made by an underline is its whole paragraph and the underline.
// Lines inside code and front matter are not headings.
func headingRanges(text string) [][2]int {
	if !strings.ContainsAny(text, "#=-") {
		return nil
	}
	fences := fenceRanges(text)
	blocks := append(indentedCodeRanges(text, fences), fences...)
	blocks = mergeRanges(append(blocks, frontMatterRange(text)...))
	var ranges [][2]int
	// paragraph is where the paragraph above the line starts, or -1. inBlock is set under a list
	// item or a table row, whose following lines belong to it rather than to a paragraph.
	paragraph, depth, inBlock := -1, 0, false
	for _, lr := range lineRanges(text) {
		line := strings.TrimSuffix(text[lr[0]:lr[1]], "\r")
		end := lr[0] + len(line)
		body := strings.TrimLeft(line, " \t>")
		quotes := strings.Count(line[:len(line)-len(body)], ">")
		switch {
		case body == "", overlapsAny(blocks, lr[0], lr[1]):
			paragraph, inBlock = -1, false
		case atxHeadingRe.MatchString(line):
			ranges = append(ranges, [2]int{lr[0], end})
			paragraph, inBlock = -1, false
		case paragraph >= 0 && quotes == depth && underlineRe.MatchString(body):
			ranges = append(ranges, [2]int{paragraph, end})
			paragraph = -1
		case blockStartRe.MatchString(body):
			paragraph, inBlock = -1, true
		case paragraph < 0 && !inBlock:
			paragraph, depth = lr[0], quotes
		}
	}
	return ranges
}

// KeepHeadings returns a copy of the sanitizer whose Fix leaves every heading as it is. Check
// still reports what it finds in them, with the replacement a person may choose to apply.
func (s *Sanitizer) KeepHeadings() *Sanitizer {
	kept := *s
	kept.keepHeadings = true
	return &kept
}

// InHeading reports, for each finding, whether it touches a heading of text.
func InHeading(text string, findings []Finding) []bool {
	in := make([]bool, len(findings))
	ranges := headingRanges(text)
	for i, f := range findings {
		in[i] = overlapsAny(ranges, f.Offset, f.Offset+len(f.Match))
	}
	return in
}
