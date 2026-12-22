package sanitize

import (
	"fmt"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// applyEdits applies edits the way an editor does, counting UTF-16 units, and fails when they
// are out of order or overlap.
func applyEdits(t *testing.T, text string, edits []Edit) string {
	t.Helper()
	units := utf16.Encode([]rune(text))
	var out []uint16
	last := 0
	for _, e := range edits {
		if e.Start < last || e.End < e.Start || e.End > len(units) {
			t.Fatalf("edit %+v is out of order or out of range", e)
		}
		out = append(append(out, units[last:e.Start]...), utf16.Encode([]rune(e.Text))...)
		last = e.End
	}
	return string(utf16.Decode(append(out, units[last:]...)))
}

// TestEdits checks that the edits between two texts are the ones a reader would name.
func TestEdits(t *testing.T) {
	t.Parallel()
	tests := []struct {
		Before     string
		After      string
		WantResult []string
	}{{ // Test 0: Nothing changed.
		Before: "same\ntext", After: "same\ntext", WantResult: nil,
	}, { // Test 1: One word, with nothing around it.
		Before: "we delve in", After: "we dig in", WantResult: []string{"delve>dig"},
	}, { // Test 2: A cut opener and the capital it moves are one change.
		Before: "In summary, we go.", After: "We go.", WantResult: []string{"In summary, we>We"},
	}, { // Test 3: A phrase stays whole.
		Before: "late due to the fact that it rained", After: "late because it rained",
		WantResult: []string{"due to the fact that>because"},
	}, { // Test 4: Punctuation changes without its words.
		Before: "a plan — it works", After: "a plan, it works", WantResult: []string{" —>,"},
	}, { // Test 5: Changes on separate lines stay apart.
		Before: "a robust one\nkept\nutilize it\n", After: "a solid one\nkept\nuse it\n",
		WantResult: []string{"robust>solid", "utilize>use"},
	}, { // Test 6: Positions count UTF-16 units.
		Before: "😀 café delve\n😀 delve", After: "😀 café dig\n😀 dig",
		WantResult: []string{"delve>dig", "delve>dig"},
	}, { // Test 7: A dropped line.
		Before: "one\ntwo\nthree", After: "one\nthree", WantResult: []string{"two\n>"},
	}, { // Test 8: From nothing, and to nothing.
		Before: "", After: "new", WantResult: []string{">new"},
	}, { // Test 9: To nothing.
		Before: "old one", After: "", WantResult: []string{"old one>"},
	}, { // Test 10: A contraction and a hyphenated word are whole words.
		Before: "it's a well-worn path", After: "it is a worn path",
		WantResult: []string{"it's>it is", "well-worn>worn"},
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			edits := Edits(test.Before, test.After)
			units := utf16.Encode([]rune(test.Before))
			var got []string
			for _, e := range edits {
				got = append(got, string(utf16.Decode(units[e.Start:e.End]))+">"+e.Text)
			}
			if diff := cmp.Diff(test.WantResult, got, cmpopts.EquateEmpty()); diff != "" {
				t.Errorf("mismatch (-want +got):\n%s", diff)
			}
			if out := applyEdits(t, test.Before, edits); out != test.After {
				t.Errorf("edits give %q, want %q", out, test.After)
			}
		})
	}
}

// TestEditsFarApart checks that texts past the search bound still come out right.
func TestEditsFarApart(t *testing.T) {
	t.Parallel()
	var before, after strings.Builder
	for i := range 3 * maxDiffSteps {
		fmt.Fprintf(&before, "a%d ", i)
		fmt.Fprintf(&after, "b%d ", i)
	}
	edits := Edits(before.String(), after.String())
	if len(edits) != 1 {
		t.Errorf("got %d edits, want 1", len(edits))
	}
	if applyEdits(t, before.String(), edits) != after.String() {
		t.Error("the edits do not give the second text")
	}
}

// FuzzEdits checks that the edits between any two texts turn one into the other.
func FuzzEdits(f *testing.F) {
	f.Add("we delve into\na robust plan", "we dig into\na solid plan")
	f.Add("a a b\n\na", "a b a\nb")
	f.Add("cafe\u0301 😀\r\n", "café 😀\n")
	f.Fuzz(func(t *testing.T, before, after string) {
		before, after = strings.ToValidUTF8(before, "?"), strings.ToValidUTF8(after, "?")
		if got := applyEdits(t, before, Edits(before, after)); got != after {
			t.Errorf("edits from %q give %q, want %q", before, got, after)
		}
	})
}

// FuzzKeepHeadings checks that no fix changes a heading, whatever surrounds it.
func FuzzKeepHeadings(f *testing.F) {
	p, err := ApplyPresets(DefaultProfile(), "cleaver")
	if err != nil {
		f.Fatal(err)
	}
	s, err := New(p)
	if err != nil {
		f.Fatal(err)
	}
	s = s.KeepHeadings()
	f.Add("In summary, \n# Delve — in\n ; so")
	f.Add("I hope this helps!\nRobust plan\n---\nx")
	f.Add(headingText)
	f.Fuzz(func(t *testing.T, in string) {
		in = strings.ToValidUTF8(in, "?")
		out, _ := s.Fix(in)
		rest := out
		for _, h := range headingsOf(in) {
			i := strings.Index(rest, h)
			if i < 0 {
				t.Fatalf("heading %q is gone: %q became %q", h, in, out)
			}
			rest = rest[i+len(h):]
		}
	})
}
