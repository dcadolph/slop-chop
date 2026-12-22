package sanitize

import (
	"regexp"
	"strings"
)

// Note markup covers the syntax note apps such as Obsidian add to Markdown: wikilinks,
// embeds, tags, block ids, footnote ids, callout types, comments, inline fields, math, and
// template code. Each one names something or is read by a program, so rewriting a word inside
// it breaks a link, a query, or a formula. The visible alias of a wikilink stays editable.

//nolint:gochecknoglobals // Compiled once, never modified.
var (
	// embedRe matches an embed, "![[file]]", whole. The text after its pipe is a size or a
	// heading rather than prose.
	embedRe = regexp.MustCompile(`!\[\[[^\[\]\n]+\]\]`)
	// wikilinkRe matches a wikilink up to its alias, or the whole link when it has none. The
	// pipe may be escaped, as it is inside a table.
	wikilinkRe = regexp.MustCompile(`\[\[[^\[\]\n|]+(?:\||\]\])`)
	// footnoteRe matches a footnote reference, "[^label]".
	footnoteRe = regexp.MustCompile(`\[\^[^\]\s]+\]`)
	// tagRe captures a tag, "#project/draft". The character before it keeps a URL fragment
	// or a heading marker from matching.
	tagRe = regexp.MustCompile(`(?m)(?:^|[\s(\[,;>])(#[\p{L}\p{N}\p{So}_/\-]+)`)
	// blockIDRe captures a block id, "^id" at the end of a line.
	blockIDRe = regexp.MustCompile(`(?m)(?:^|[ \t])(\^[A-Za-z0-9\-]+)[ \t]*\r?$`)
	// calloutRe captures a callout type, "[!note]" at the start of a quote line.
	calloutRe = regexp.MustCompile(`(?m)^[ \t>]*>[ \t]*(\[![^\]\n]+\][+\-]?)`)
	// noteCommentRe matches a comment, "%% text %%", which may span lines. Plugins store
	// their settings in these.
	noteCommentRe = regexp.MustCompile(`(?s)%%.*?%%`)
	// lineFieldRe captures a field that fills a line, "key:: value". The value is data that
	// queries compare, so it is protected along with the key.
	lineFieldRe = regexp.MustCompile(
		`(?m)^[ \t>]*(?:[-*+][ \t]+(?:\[.\][ \t]+)?)?([\p{L}\p{N}_*][^\n:.;!?()\[\]]{0,60}::(?:[ \t][^\n]*)?)\r?$`)
	// spanFieldRe matches a bracketed field, "[key:: value]" or "(key:: value)".
	spanFieldRe = regexp.MustCompile(`\[[^\[\]\n:]+::[^\[\]\n]*\]|\([^()\n:]+::[ \t][^()\n]*\)`)
	// templateRe matches template code, "<% code %>", which may span lines.
	templateRe = regexp.MustCompile(`(?s)<%.*?%>`)
	// htmlTagRe matches an HTML tag with its attributes. The text between tags is prose.
	htmlTagRe = regexp.MustCompile(`</?[A-Za-z][A-Za-z0-9\-]*(?:\s[^<>]*)?/?>`)
)

// noteRanges returns the byte ranges of note markup in text. The ranges are unsorted and may
// overlap. Each kind is scanned only where its marker appears, since the rewrite passes ask
// for the ranges again after every rule that changed the text.
func noteRanges(text string) [][2]int {
	var ranges [][2]int
	scan := func(marker string, re *regexp.Regexp, group int) {
		eachLineWith(text, marker, func(start, end int) {
			for _, loc := range re.FindAllStringSubmatchIndex(text[start:end], -1) {
				ranges = append(ranges, [2]int{start + loc[2*group], start + loc[2*group+1]})
			}
		})
	}
	scan("![[", embedRe, 0)
	scan("[[", wikilinkRe, 0)
	scan("[^", footnoteRe, 0)
	scan("#", tagRe, 1)
	scan("^", blockIDRe, 1)
	scan("[!", calloutRe, 1)
	scan("::", lineFieldRe, 1)
	scan("::", spanFieldRe, 0)
	// These three may span lines, so they read the whole text.
	for _, m := range []struct {
		marker string
		re     *regexp.Regexp
	}{{"%%", noteCommentRe}, {"<%", templateRe}, {"<", htmlTagRe}} {
		if !strings.Contains(text, m.marker) {
			continue
		}
		for _, loc := range m.re.FindAllStringIndex(text, -1) {
			ranges = append(ranges, [2]int{loc[0], loc[1]})
		}
	}
	return append(ranges, mathRanges(text)...)
}

// eachLineWith calls visit with the range of every line of text that holds marker, without its
// line break.
func eachLineWith(text, marker string, visit func(start, end int)) {
	for at := 0; at < len(text); {
		next := strings.Index(text[at:], marker)
		if next < 0 {
			return
		}
		start, end := lineStart(text, at+next), lineEnd(text, at+next)
		visit(start, end)
		at = end + 1
	}
}

// mathRanges returns the byte ranges of math: a "$$" block, which may span lines, and an
// inline "$x$" span on one line. An inline span opens on a dollar sign with no space after
// it and closes on one with no space before it and no digit after it, so two prices in a
// sentence are not read as a formula.
func mathRanges(text string) [][2]int {
	var ranges [][2]int
	for i := 0; i < len(text); {
		next := strings.IndexByte(text[i:], '$')
		if next < 0 {
			break
		}
		i += next
		if i > 0 && text[i-1] == '\\' {
			i++
			continue
		}
		if strings.HasPrefix(text[i:], "$$") {
			end := strings.Index(text[i+2:], "$$")
			if end < 0 {
				break
			}
			ranges = append(ranges, [2]int{i, i + 2 + end + 2})
			i += 2 + end + 2
			continue
		}
		end := inlineMathEnd(text, i)
		if end < 0 {
			i++
			continue
		}
		ranges = append(ranges, [2]int{i, end})
		i = end
	}
	return ranges
}

// inlineMathEnd returns the offset past the inline math span opened by the dollar sign at i,
// or -1 when none closes on the same line.
func inlineMathEnd(text string, i int) int {
	if i+1 >= len(text) || strings.IndexByte(" \t\r\n", text[i+1]) >= 0 {
		return -1
	}
	for j := i + 1; j < len(text) && text[j] != '\n'; j++ {
		if text[j] != '$' || text[j-1] == '\\' {
			continue
		}
		spaced := text[j-1] == ' ' || text[j-1] == '\t'
		digit := j+1 < len(text) && text[j+1] >= '0' && text[j+1] <= '9'
		if !spaced && !digit {
			return j + 1
		}
	}
	return -1
}
