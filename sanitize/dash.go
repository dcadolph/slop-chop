package sanitize

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// The em-dash swap, the rule that has to read context before it fires: a dash pair around
// an aside is not the dash splicing two clauses, and neither is a dateline.

// The em-dash swap is the one character rule that reads its surroundings. A lone dash
// stands in for a comma, which is what models overuse it for. A matched pair fencing a
// phrase that opens on a coordinating conjunction is doing emphasis instead, and commas
// there produce "a comprehensive, and robust, plan", which is worse English than the
// input. Dropping that pair gives "a comprehensive and robust plan".
const (
	// emDash is the character the swap is keyed on.
	emDash = "—"
	// emDashComma is the default replacement, the one the context check applies to.
	emDashComma = ", "
)

// dashConjunctions are the words that, opening a dash-fenced phrase, mark the pair as
// emphasis rather than an aside.
//
//nolint:gochecknoglobals // Immutable lookup.
var dashConjunctions = map[string]bool{
	"and": true, "or": true, "but": true, "nor": true, "yet": true, "so": true,
}

// emDashSwap returns the replacement for one em-dash, dropping it to a space when it is
// half of a conjunction-led pair and using def everywhere else. Spacing cleanup leaves a table
// row alone, so there a replacement never adds a space beside one the text already has.
func emDashSwap(def string) func(text string, loc []int) string {
	return func(text string, loc []int) string {
		repl := def
		if conjunctionDashPair(text, loc[0]) {
			repl = " "
		}
		if loc[1] < len(text) && text[loc[1]] == ' ' && inTableRow(text, loc[0]) {
			return strings.TrimRight(repl, " ")
		}
		return repl
	}
}

// conjunctionDashPair reports whether the em-dash at offset i opens or closes a pair
// fencing a phrase that starts with a coordinating conjunction. Both dashes must sit on
// one line, so a dash ending a line is never read as half of a pair.
func conjunctionDashPair(text string, i int) bool {
	start, end := lineStart(text, i), lineEnd(text, i)
	// The line is scanned with its inline code spans blanked: a dash inside backticks
	// is code, and pairing a prose dash with it silently eats the comma the prose dash
	// needs.
	line := maskInlineSpans(text[start:end])
	li := i - start
	after := li + len(emDash)
	// As the opening dash: a conjunction follows it and another dash closes the phrase.
	if dashConjunctions[firstWord(line[after:])] &&
		strings.Contains(line[after:], emDash) {
		return true
	}
	// As the closing dash: an earlier dash on this line opens a phrase whose first word
	// is a conjunction.
	if open := strings.LastIndex(line[:li], emDash); open >= 0 {
		return dashConjunctions[firstWord(line[open+len(emDash):li])]
	}
	return false
}

// maskInlineSpans returns line with every backtick-delimited span blanked to spaces,
// length preserved, so a scan over the result sees prose only.
func maskInlineSpans(line string) string {
	if !strings.Contains(line, "`") {
		return line
	}
	b := []byte(line)
	i := 0
	for i < len(b) {
		if b[i] != '`' {
			i++
			continue
		}
		n := backtickRun(line, i)
		endSpan := spanEnd(line, i+n, n)
		if endSpan < 0 {
			i += n
			continue
		}
		for j := i; j < endSpan; j++ {
			b[j] = ' '
		}
		i = endSpan
	}
	return string(b)
}

// firstWord returns the first run of letters in s, lower-cased, skipping leading spaces.
func firstWord(s string) string {
	s = strings.TrimLeft(s, " \t")
	end := 0
	for end < len(s) && (('a' <= s[end] && s[end] <= 'z') || ('A' <= s[end] && s[end] <= 'Z')) {
		end++
	}
	return strings.ToLower(s[:end])
}

// lineEnd returns the offset of the newline ending the line holding i, or the end of the
// text when the line is the last one.
func lineEnd(text string, i int) int {
	if n := strings.IndexByte(text[i:], '\n'); n >= 0 {
		return i + n
	}
	return len(text)
}

// emDashKeep reports whether an em-dash should be swapped at all. Three human
// conventions keep their dash: interrupted speech, where the dash is pressed against a
// closing quote; a wire-service dateline, the all-caps opener before the first dash of
// the line; and a transcript speaker line, which renders false starts as spaced dashes.
// A dash that is not English punctuation at all, per notEnglishDash, is never swapped, and
// neither is one that fills a table cell by itself to say it is empty, or one that opens the
// signature under a block quote.
func emDashKeep(text string, start, end int) bool {
	if notEnglishDash(text, start, end) || fillsCell(text, start, end) || signsQuote(text, start) {
		return false
	}
	if end < len(text) {
		switch text[end] {
		case '"', '\'':
			return false
		}
		if strings.HasPrefix(text[end:], "”") || strings.HasPrefix(text[end:], "’") {
			return false
		}
	}
	return !capsPrefixLine(text[lineStart(text, start):start])
}

// fillsCell reports whether the dash at text[start:end] is all there is in its table cell.
func fillsCell(text string, start, end int) bool {
	before := strings.TrimRight(text[lineStart(text, start):start], " \t")
	after := strings.Trim(text[end:lineEnd(text, end)], " \t\r")
	return (strings.HasSuffix(before, "|") && (after == "" || after[0] == '|')) ||
		(before == "" && strings.HasPrefix(after, "|"))
}

// signsQuote reports whether the dash at start opens a line of a block quote, as in "> — Name".
func signsQuote(text string, start int) bool {
	before := strings.TrimSpace(text[lineStart(text, start):start])
	return before != "" && strings.Trim(before, "> ") == ""
}

// capsPrefixLine reports whether prefix, the text from a line start up to a dash, is a
// dateline or speaker label: an opening run of two or more capitals, joined only by
// spaces and name punctuation, optionally closed by a colon with anything after it.
func capsPrefixLine(prefix string) bool {
	caps := 0
	for i := 0; i < len(prefix); i++ {
		switch c := prefix[i]; {
		case 'A' <= c && c <= 'Z':
			caps++
		case c == ' ' || c == '.' || c == ',' || c == '\'' || c == '-':
		case c == ':':
			return caps >= 2
		default:
			return false
		}
	}
	return caps >= 2
}

// cjkWindow is how many bytes on each side of a dash, within its line, the CJK check
// reads. Reading the whole line made a long one-line paste quadratic in its dashes.
const cjkWindow = 64

// notEnglishDash reports whether the em-dash at text[start:end] belongs to another
// convention: one of a doubled pair, which is the Chinese and Japanese dash; one between
// two digits, a range like "553—561"; or one with CJK text beside it on its line, where a
// comma swap would put Latin punctuation inside a CJK sentence.
func notEnglishDash(text string, start, end int) bool {
	if strings.HasSuffix(text[:start], emDash) || strings.HasPrefix(text[end:], emDash) {
		return true
	}
	if start > 0 && end < len(text) && '0' <= text[start-1] && text[start-1] <= '9' &&
		'0' <= text[end] && text[end] <= '9' {
		return true
	}
	lo := max(0, start-cjkWindow)
	if n := strings.LastIndexByte(text[lo:start], '\n'); n >= 0 {
		lo += n + 1
	}
	for lo < start && !utf8.RuneStart(text[lo]) {
		lo++
	}
	hi := min(len(text), end+cjkWindow)
	if n := strings.IndexByte(text[end:hi], '\n'); n >= 0 {
		hi = end + n
	}
	for _, r := range text[lo:hi] {
		if unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
			return true
		}
	}
	return false
}
