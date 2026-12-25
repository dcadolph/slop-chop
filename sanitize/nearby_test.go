package sanitize

import (
	"fmt"
	"math/rand/v2"
	"os"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// TestReachOf checks how many line breaks each pattern shape is taken to cross.
func TestReachOf(t *testing.T) {
	t.Parallel()
	tests := []struct {
		In   string
		Want int
	}{{ // Test 0: Words on one line.
		In: `(?i)\bwould[ \t]+you\b`, Want: 0,
	}, { // Test 1: A run of any white space crosses one break, however many blank lines it takes.
		In: `delve\s+into`, Want: 1,
	}, { // Test 2: Each run counts.
		In: `a\s+b\s*c`, Want: 2,
	}, { // Test 3: The longer branch counts.
		In: `a(?:\s+b\s+|x)c`, Want: 2,
	}, { // Test 4: A bounded repeat multiplies.
		In: `(?:\w+\s+){1,3}end`, Want: 3,
	}, { // Test 5: A bounded class that holds a break may be all breaks.
		In: `not[^.]{1,4}but`, Want: 4,
	}, { // Test 6: A class that leaves the break out crosses nothing.
		In: `not[^.\n]*but`, Want: 0,
	}, { // Test 7: An open class that holds a break has no bound.
		In: `not[^.]*but`, Want: noReach,
	}, { // Test 8: Neither has an open run of lines.
		In: `(?:\w+\s+)+end`, Want: noReach,
	}, { // Test 9: The start of a line reads the same in a part.
		In: `(?m)^Overall`, Want: 0,
	}, { // Test 10: The end of a line does not.
		In: `(?m)overall$`, Want: noReach,
	}, { // Test 11: The start of the text does not.
		In: `^Overall`, Want: noReach,
	}, { // Test 12: Nor does the inside of a word.
		In: `over\B`, Want: noReach,
	}, { // Test 13: Too many breaks are as good as no bound.
		In: `a[^.]{1,40}b`, Want: noReach,
	}, { // Test 14: A pattern that does not compile.
		In: `(`, Want: noReach,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			if got := reachOf(test.In); got != test.Want {
				t.Errorf("reachOf(%q) = %d, want %d", test.In, got, test.Want)
			}
		})
	}
}

// brokenLines returns text with some of its spaces turned into line breaks of every kind, so that
// tells fall across lines, blank lines, and the edges of blocks.
func brokenLines(text string, r *rand.Rand) string {
	breaks := []string{"\n", "\n\n", "\r\n", "\r\n\r\n", " \n \t\n", "\n  ", "\n- ", "\n\n\n"}
	var b strings.Builder
	for _, c := range text {
		if c == ' ' && r.IntN(4) == 0 {
			b.WriteString(breaks[r.IntN(len(breaks))])
			continue
		}
		b.WriteRune(c)
	}
	return b.String()
}

// longTexts returns texts long enough for a line index: pages of this repository, the corpus joined
// up, and the same with their lines broken in odd places.
func longTexts(t *testing.T) []string {
	t.Helper()
	var texts []string
	for _, name := range []string{"../docs/TELLS.md", "../README.md", "../docs/ENGINE.md"} {
		page, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("read page: %v", err)
		}
		texts = append(texts, string(page))
	}
	corpus := corpusTexts(t, 200)
	for i := 0; i < len(corpus); i += 50 {
		part := corpus[i:min(i+50, len(corpus))]
		if text := strings.Join(part, "\n\n"); len(text) > 2*nearbyMinBytes {
			texts = append(texts, text, strings.Join(part, "\n"))
		}
	}
	r := rand.New(rand.NewPCG(1, 2))
	for _, text := range texts {
		texts = append(texts, brokenLines(text, r), brokenLines(text, r))
	}
	return texts
}

// TestFindNearChangesNothing checks every rule of every preset, and fails when scanning the parts
// that may hold a match finds anything else than scanning the whole text. It also requires the
// parts to be a small share of the text, so an index that rules nothing out cannot pass.
func TestFindNearChangesNothing(t *testing.T) {
	t.Parallel()
	p, err := ApplyPresets(DefaultProfile(), PresetNames()...)
	if err != nil {
		t.Fatalf("ApplyPresets: %v", err)
	}
	s, err := New(p)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	found, scanned, total := 0, 0, 0
	for i, text := range longTexts(t) {
		unwrapped := unwrapProse(text)
		grams := newGramIndex(text, unwrapped)
		if grams.lines == nil {
			t.Fatalf("text %d of %d bytes has no line index", i, len(text))
		}
		for _, r := range s.rules {
			if r.re == nil {
				continue
			}
			for _, side := range []string{text, unwrapped} {
				want := r.re.FindAllStringSubmatchIndex(side, -1)
				got := findNear(r.re, r.need, r.reach, side, grams)
				if diff := cmp.Diff(want, got, cmpopts.EquateEmpty()); diff != "" {
					t.Errorf("text %d, rule %s: mismatch (-whole +near):\n%s", i, r.Name, diff)
				}
				found += len(want)
			}
			total += len(text)
			switch {
			case !r.need.mayMatch(grams):
			case r.reach == noReach || len(r.need) == 0:
				scanned += len(text)
			default:
				for _, span := range grams.lines.spans(r.need, r.reach) {
					scanned += span[1] - span[0]
				}
			}
		}
	}
	t.Logf("%d matches, scanned %.1f%% of the text", found, 100*float64(scanned)/float64(total))
	if found < 1000 {
		t.Errorf("only %d matches, too few to prove anything", found)
	}
	if scanned*4 > total {
		t.Errorf("scanned %d of %d bytes, want under a quarter", scanned, total)
	}
}

// TestLineIndexBlocks checks where a text is cut and that a text the index would misread gets none.
func TestLineIndexBlocks(t *testing.T) {
	t.Parallel()
	line := strings.Repeat("word ", 20)
	page := strings.Repeat(line+"\n\n", 100)
	tests := []struct {
		In       string
		WantNone bool
	}{{ // Test 0: Paragraphs.
		In: page,
	}, { // Test 1: More lines than blocks.
		In: strings.Repeat("a b\n", 9000),
	}, { // Test 2: Blank lines at both ends.
		In: "\n\n \n" + page + "\n\n",
	}, { // Test 3: Too short.
		In: line + "\n\n" + line, WantNone: true,
	}, { // Test 4: One line.
		In: strings.Repeat(line, 100), WantNone: true,
	}, { // Test 5: A form feed is a blank line to a pattern and not to the index.
		In: page + "\f\n" + page, WantNone: true,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			x := newLineIndex(test.In)
			if (x == nil) != test.WantNone {
				t.Fatalf("index is nil: %t, want %t", x == nil, test.WantNone)
			}
			if x == nil {
				return
			}
			if n := len(x.starts) - 1; n > maxBlocks {
				t.Errorf("%d blocks, want at most %d", n, maxBlocks)
			}
			for i, at := range x.starts[1 : len(x.starts)-1] {
				if test.In[at-1] != '\n' || blankFrom(test.In, at) || at <= x.starts[i] {
					t.Errorf("block %d starts at %d, which does not open a line of text", i+1, at)
				}
			}
		})
	}
}
