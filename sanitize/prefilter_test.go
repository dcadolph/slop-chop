package sanitize

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// TestNeedOf checks what the analysis reads out of each pattern shape.
func TestNeedOf(t *testing.T) {
	t.Parallel()
	tests := []struct {
		In   string
		Want need
	}{{ // Test 0: A literal, folded.
		In: `(?i)\bLeverage\b`, Want: need{{"leverage"}},
	}, { // Test 1: An alternation takes a string from every branch.
		In: `\b(?:robust|delve)\b`, Want: need{{"robust", "delve"}},
	}, { // Test 2: A gap ends one run and starts the next.
		In: `(?i)\bwould[ \t]+you\b`, Want: need{{"would"}, {"you"}},
	}, { // Test 3: An optional part yields both strings.
		In: `isn'?t`, Want: need{{"isnt", "isn't"}},
	}, { // Test 4: A small class is listed, with its cases folded together.
		In: `[Mm]ay`, Want: need{{"may"}},
	}, { // Test 5: A branch that requires nothing leaves nothing required.
		In: `robust|\p{L}+`, Want: nil,
	}, { // Test 6: One letter is too short to test for.
		In: `;[ \t]+(\p{L})`, Want: nil,
	}, { // Test 7: A repeated group is required at least once.
		In: `(?:very )+good`, Want: need{{"very "}, {"good"}},
	}, { // Test 8: A starred group is not required.
		In: `(?:very )*good`, Want: need{{"good"}},
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(test.Want, needOf(test.In), cmpopts.EquateEmpty(),
				cmpopts.SortSlices(func(a, b string) bool { return a < b })); diff != "" {
				t.Errorf("needOf mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

// TestPrefilterKeepsCaseFolds checks that the letters a case-insensitive pattern matches
// beyond ASCII still reach the scan.
func TestPrefilterKeepsCaseFolds(t *testing.T) {
	t.Parallel()
	tests := []struct {
		Pattern string
		Text    string
	}{{ // Test 0: The long s folds to s.
		Pattern: `(?i)seamless`, Text: "a \u017feamle\u017fs plan",
	}, { // Test 1: The Kelvin sign folds to k.
		Pattern: `(?i)key`, Text: "the \u212aey point",
	}, { // Test 2: Accented capitals.
		Pattern: `(?i)éclat`, Text: "ÉCLAT",
	}, { // Test 3: A sigma has three forms.
		Pattern: `(?i)λόγος`, Text: "ΛΌΓΟΣ",
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			if !regexp.MustCompile(test.Pattern).MatchString(test.Text) {
				t.Fatalf("%q does not match %q, so the case proves nothing", test.Pattern, test.Text)
			}
			if !needOf(test.Pattern).mayMatch(newGramIndex(test.Text)) {
				t.Errorf("prefilter ruled out %q in %q", test.Pattern, test.Text)
			}
		})
	}
}

// TestPrefilterChangesNothing checks every rule of every preset against the corpus, and fails
// when the prefilter rules out a text the rule's pattern matches. It also requires the filter
// to rule out most pairs, so a filter that never fires cannot pass.
func TestPrefilterChangesNothing(t *testing.T) {
	t.Parallel()
	p, err := ApplyPresets(DefaultProfile(), PresetNames()...)
	if err != nil {
		t.Fatalf("ApplyPresets: %v", err)
	}
	s, err := New(p)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	texts := corpusTexts(t, 60)
	indexes := make([]*gramIndex, len(texts))
	for i, text := range texts {
		indexes[i] = newGramIndex(text)
	}
	skipped, total := 0, 0
	for _, r := range s.rules {
		if r.re == nil {
			continue
		}
		for i, text := range texts {
			total++
			if r.need.mayMatch(indexes[i]) {
				continue
			}
			skipped++
			if loc := r.re.FindStringIndex(text); loc != nil {
				t.Errorf("rule %s: prefilter hid %q", r.Name, text[loc[0]:loc[1]])
			}
		}
	}
	if skipped*2 < total {
		t.Errorf("prefilter skipped %d of %d scans, want more than half", skipped, total)
	}
}

// TestReviewMatchesParts checks that Review and Read return what the separate calls return.
func TestReviewMatchesParts(t *testing.T) {
	t.Parallel()
	s := cleaverSanitizer(t)
	for i, text := range append(corpusTexts(t, 20), "", "A plain line.") {
		out, findings := s.Fix(text)
		want := Review{
			Output:     out,
			Findings:   findings,
			Remaining:  s.Check(out),
			Score:      s.Score(text),
			ScoreAfter: s.Score(out),
		}
		if diff := cmp.Diff(want, s.Review(text), cmpopts.EquateEmpty(),
			cmpopts.IgnoreUnexported(Finding{})); diff != "" {
			t.Errorf("text %d: Review mismatch (-want +got):\n%s", i, diff)
		}
		read, score := s.Read(text)
		if diff := cmp.Diff(want.Findings, read, cmpopts.EquateEmpty(),
			cmpopts.IgnoreUnexported(Finding{})); diff != "" {
			t.Errorf("text %d: Read findings mismatch (-want +got):\n%s", i, diff)
		}
		if diff := cmp.Diff(want.Score, score); diff != "" {
			t.Errorf("text %d: Read score mismatch (-want +got):\n%s", i, diff)
		}
	}
}

// corpusTexts returns up to n texts spread across the test corpus.
func corpusTexts(t *testing.T, n int) []string {
	t.Helper()
	f, err := os.Open("testdata/corpus.jsonl")
	if err != nil {
		t.Fatalf("open corpus: %v", err)
	}
	defer func() { _ = f.Close() }()
	var all []string
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 1<<24)
	for sc.Scan() {
		var row struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(sc.Bytes(), &row); err != nil {
			t.Fatalf("decode corpus: %v", err)
		}
		if strings.TrimSpace(row.Text) != "" {
			all = append(all, row.Text)
		}
	}
	if err := sc.Err(); err != nil {
		t.Fatalf("read corpus: %v", err)
	}
	if len(all) == 0 {
		t.Fatal("corpus holds no texts")
	}
	step := max(1, len(all)/n)
	var out []string
	for i := 0; i < len(all) && len(out) < n; i += step {
		out = append(out, all[i])
	}
	return out
}
