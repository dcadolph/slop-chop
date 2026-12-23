package sanitize

import (
	"fmt"
	"strings"
	"testing"
)

// testSlop is a paragraph dense with distinct tells.
const testSlop = "In summary, community gardens play a pivotal role in our town. Moreover, we leverage a " +
	"robust plan to foster connection, and we delve into every bed with care.\n\n" +
	"Rosa keeps the seed list, and Ben fixes the gate before March. We utilize two rain barrels.\n\n"

// testPlain is a paragraph with no tells.
const testPlain = "The kettle is on. Ana left the keys under the blue pot, and the dog has been fed. " +
	"Bring the ladder back on Friday, and tell Ben that the gate still sticks.\n\n"

// TestWindowsCover checks where long texts are cut, and that the windows leave no gap.
func TestWindowsCover(t *testing.T) {
	t.Parallel()
	sentence := "The crew reached the ridge before noon and set a mark on the rock there. "
	code := "```go\n" + strings.Repeat("x := 1 // Set it. Then go.\n\n", 200) + "```\n\n"
	table := "| a | b |\n|---|---|\n" + strings.Repeat("| One. Two. Three. | Four. Five. |\n", 100)
	item := "- " + strings.Repeat("Wash it. Dry it. ", 10) + "\n\n  Then put it back. It goes there.\n"
	tests := []struct {
		In       string
		WantMore bool
		Whole    string
	}{{ // Test 0: Empty text is one window.
		In: "",
	}, { // Test 1: A short text is one window.
		In: strings.Repeat(testPlain, 8),
	}, { // Test 2: Paragraphs are cut at blank lines.
		In: strings.Repeat(testPlain, 60), WantMore: true, Whole: strings.TrimSpace(testPlain),
	}, { // Test 3: One long paragraph is cut between sentences.
		In: strings.Repeat(sentence, 100), WantMore: true, Whole: strings.TrimSpace(sentence),
	}, { // Test 4: A fence with blank lines stays whole.
		In: strings.Repeat(testPlain, 12) + code + strings.Repeat(testPlain, 12), WantMore: true, Whole: code,
	}, { // Test 5: A table stays whole.
		In: strings.Repeat(testPlain, 12) + table + "\n" + strings.Repeat(testPlain, 12), WantMore: true, Whole: table,
	}, { // Test 6: A list is cut between items, never inside one.
		In: strings.Repeat(item, 40), WantMore: true, Whole: item,
	}, { // Test 7: Carriage returns end lines too.
		In: strings.ReplaceAll(strings.Repeat(testPlain, 60), "\n", "\r\n"), WantMore: true,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			got := windows(test.In, maskCode(test.In))
			if (len(got) > 1) != test.WantMore {
				t.Fatalf("%d windows, want more than one: %v", len(got), test.WantMore)
			}
			at, whole := 0, 0
			for _, w := range got {
				if w.start != at {
					t.Errorf("window starts at %d, want %d", w.start, at)
				}
				if len(got) > 1 && w.words < windowMinWords {
					t.Errorf("window of %d words", w.words)
				}
				at = w.end
				if test.Whole != "" {
					whole += strings.Count(test.In[w.start:w.end], test.Whole)
				}
			}
			if at != len(test.In) {
				t.Errorf("windows end at %d of %d", at, len(test.In))
			}
			if want := strings.Count(test.In, test.Whole); test.Whole != "" && whole != want {
				t.Errorf("%d of %d stretches left whole", whole, want)
			}
		})
	}
}

// TestScoreHoldsOverLength checks that length alone moves no text to another band.
func TestScoreHoldsOverLength(t *testing.T) {
	t.Parallel()
	s, err := New(DefaultProfile())
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{1, 5, 10, 20, 60} {
		if got := s.Score(strings.Repeat(testSlop, n)); got.Value < 80 {
			t.Errorf("slop %d times scores %d, want at least 80", n, got.Value)
		}
	}
	page := testPlain + testPlain + testPlain
	for _, habit := range []string{"The plan is robust. ", "The gate — it squeaks. "} {
		few := s.Score(strings.Repeat(habit+page, 5))
		many := s.Score(strings.Repeat(habit+page, 60))
		t.Logf("%q: %d at 5 times, %d at 60", habit, few.Value, many.Value)
		if few.Band() != many.Band() {
			t.Errorf("%q: band %v at 5 times, %v at 60", habit, few.Band(), many.Band())
		}
	}
}

// TestScoreWorst checks that one bad page in a clean text is found where it stands.
func TestScoreWorst(t *testing.T) {
	t.Parallel()
	s, err := New(DefaultProfile())
	if err != nil {
		t.Fatal(err)
	}
	clean, bad := strings.Repeat(testPlain, 80), strings.Repeat(testSlop, 8)
	got := s.Score(clean + bad + clean)
	if got.Worst == nil {
		t.Fatal("no worst window")
	}
	if got.Value >= 25 || got.Worst.Value < 55 {
		t.Errorf("score %d with worst %d, want under 25 and at least 55", got.Value, got.Worst.Value)
	}
	end := got.Worst.Offset + got.Worst.Length
	if end <= len(clean) || got.Worst.Offset >= len(clean)+len(bad) {
		t.Errorf("worst window is %d to %d, away from the slop", got.Worst.Offset, end)
	}
	parts := got.Density + got.Hedging + got.Weighing + got.Drumbeat + got.Tails + got.Clauses + got.Cadence + got.Evidence
	if d := parts - got.Value; d < -4 || d > 4 {
		t.Errorf("parts add up to %d, value is %d", parts, got.Value)
	}
	if one := s.Score(testSlop); one.Worst != nil {
		t.Errorf("a short text has a worst window: %+v", *one.Worst)
	}
}

// TestShortTextsStayWhole checks that every corpus passage under the limit is one window, so it
// scores as it did before long texts were cut.
func TestShortTextsStayWhole(t *testing.T) {
	t.Parallel()
	s, err := New(DefaultProfile())
	if err != nil {
		t.Fatal(err)
	}
	short := 0
	for _, p := range append(loadCorpus(t), loadLongform(t)...) {
		got := s.Score(p.Text)
		if got.Words >= windowMaxWords {
			continue
		}
		short++
		if n := len(windows(p.Text, maskCode(p.Text))); n != 1 || got.Worst != nil {
			t.Errorf("%.40q: %d words in %d windows, worst %v", p.Text, got.Words, n, got.Worst)
		}
	}
	t.Logf("%d passages under %d words", short, windowMaxWords)
}
