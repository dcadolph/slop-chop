package sanitize

import "strings"

const (
	// windowWords is how many words of prose fill a window of a long text.
	windowWords = 200
	// windowMaxWords is the size a paragraph may not carry a window past while there is a
	// place to cut inside it. A text shorter than this is one window.
	windowMaxWords = 300
	// windowMinWords is the smallest last window. A shorter one joins the window before it.
	windowMinWords = 100
)

// window is one stretch of a text that is scored by itself.
type window struct {
	// start and end are the byte offsets of the stretch.
	start, end int
	// words is how many words of prose it holds, with code blanked.
	words int
}

// block is a stretch of text that a blank line may end, with the places inside it where a
// long one can be cut.
type block struct {
	// start and end are the byte offsets of the block, its closing blank lines included.
	start, end int
	// cuts are the offsets inside the block that start a sentence or a list item.
	cuts []int
}

// windows splits text into the stretches it is scored in, filled from the top. The windows
// cover the text without a gap, and prose is the same text with code blanked.
func windows(text, prose string) []window {
	return windowsOf(text, prose, windowWords)
}

// windowsOf splits text into windows of at least size words, with the other limits in
// proportion to it.
func windowsOf(text, prose string, size int) []window {
	most, least := size*windowMaxWords/windowWords, size*windowMinWords/windowWords
	total := len(strings.Fields(prose))
	if total < most {
		return []window{{end: len(text), words: total}}
	}
	var out []window
	cur := window{}
	take := func(to int) {
		cur.words += len(strings.Fields(prose[cur.end:to]))
		cur.end = to
		if cur.words >= size {
			out = append(out, cur)
			cur = window{start: to, end: to}
		}
	}
	for _, b := range blocks(text, prose) {
		left := len(strings.Fields(prose[b.start:b.end]))
		for _, cut := range b.cuts {
			if cur.words+left <= most {
				break
			}
			left -= len(strings.Fields(prose[cur.end:cut]))
			take(cut)
		}
		take(b.end)
	}
	if cur.end > cur.start {
		if len(out) > 0 && cur.words < least {
			last := &out[len(out)-1]
			last.end, last.words = cur.end, last.words+cur.words
		} else {
			out = append(out, cur)
		}
	}
	return out
}

// blocks splits text at its blank lines. A blank line inside a fence, or before an indented
// line that carries on a list item, ends nothing.
func blocks(text, prose string) []block {
	fences := fenceRanges(text)
	var out []block
	cur := block{}
	blank, list := false, false
	for pos := 0; pos < len(text); {
		for len(fences) > 0 && fences[0][1] <= pos {
			fences = fences[1:]
		}
		next := len(text)
		if i := strings.IndexByte(text[pos:], '\n'); i >= 0 {
			next = pos + i + 1
		}
		line := text[pos:next]
		if len(fences) > 0 && pos > fences[0][0] {
			blank = false
			pos = next
			continue
		}
		fields := strings.Fields(line)
		if len(fields) == 0 {
			blank = true
			pos = next
			continue
		}
		indented := line[0] == ' ' || line[0] == '\t'
		item := !indented && isListMarker(fields[0])
		if blank && (!list || !indented) {
			cur.end = pos
			out = append(out, cur)
			cur, list = block{start: pos}, false
		} else if item && pos > cur.start {
			cur.cuts = append(cur.cuts, pos)
		}
		blank, list = false, list || item
		if !list && fields[0][0] != '|' {
			cur.cuts = appendSentenceStarts(cur.cuts, text, prose, pos, next)
		}
		pos = next
	}
	cur.end = len(text)
	return append(out, cur)
}

// appendSentenceStarts adds the offsets in text[from:to] where a sentence has ended and
// another starts on the same line.
func appendSentenceStarts(cuts []int, text, prose string, from, to int) []int {
	for i := from; i < to; i++ {
		c := prose[i]
		if c != '.' && c != '!' && c != '?' || c == '.' && abbreviationEnd(text, i) {
			continue
		}
		j := i + 1
		for j < to && strings.IndexByte(".!?\"')]*_", prose[j]) >= 0 {
			j++
		}
		start := j
		for start < to && (text[start] == ' ' || text[start] == '\t' || text[start] == '\n' || text[start] == '\r') {
			start++
		}
		if start > j && start < to {
			cuts = append(cuts, start)
		}
		i = j - 1
	}
	return cuts
}
