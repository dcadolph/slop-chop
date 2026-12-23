package sanitize

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// TestReader checks that a Reader answers as its Sanitizer does, whatever it was asked before, and
// that it reads each text once.
func TestReader(t *testing.T) {
	t.Parallel()
	calm := strings.Repeat("The cat sat on the mat and looked out at the rain for a while. ", 30)
	sloppy := "# We utilize it\n\n" + calm + "We utilize a robust plan. In summary, they delve into it."
	tests := []struct {
		// Texts are chopped in turn, each after a check of it when Check is set.
		Texts     []string
		Check     bool
		WantReads int
	}{{ // Test 0: A chop of a text nobody checked reads it and what it leaves.
		Texts: []string{sloppy}, WantReads: 2,
	}, { // Test 1: A chop after a check reads only what it leaves.
		Texts: []string{sloppy}, Check: true, WantReads: 2,
	}, { // Test 2: The same text again, as after an undo, reads nothing.
		Texts: []string{sloppy, sloppy}, Check: true, WantReads: 2,
	}, { // Test 3: A clean text is read once.
		Texts: []string{calm}, Check: true, WantReads: 1,
	}, { // Test 4: A text that differs by one letter is another text.
		Texts: []string{sloppy, sloppy + "s"}, Check: true, WantReads: 4,
	}, { // Test 5: An empty text.
		Texts: []string{""}, Check: true, WantReads: 1,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			s, err := New(DefaultProfile())
			if err != nil {
				t.Fatal(err)
			}
			r := NewReader(s)
			reads := 0
			r.read = func(text string) ([]Finding, Score) {
				reads++
				return s.Read(text)
			}
			same := cmpopts.IgnoreUnexported(Finding{})
			for _, text := range test.Texts {
				if test.Check {
					findings, score := r.Read(text)
					wantFindings, wantScore := s.Read(text)
					if diff := cmp.Diff(wantFindings, findings, same); diff != "" {
						t.Errorf("findings mismatch (-want +got):\n%s", diff)
					}
					if diff := cmp.Diff(wantScore, score); diff != "" {
						t.Errorf("score mismatch (-want +got):\n%s", diff)
					}
				}
				if diff := cmp.Diff(s.KeepHeadings().Review(text), r.ReviewBody(text), same); diff != "" {
					t.Errorf("review mismatch (-want +got):\n%s", diff)
				}
			}
			if reads != test.WantReads {
				t.Errorf("read %d texts, want %d", reads, test.WantReads)
			}
			for _, text := range test.Texts {
				if diff := cmp.Diff(s.Review(text), r.Review(text), same); diff != "" {
					t.Errorf("review with headings mismatch (-want +got):\n%s", diff)
				}
			}
		})
	}
}

// TestReaderForgets checks that a Reader keeps only its last few texts.
func TestReaderForgets(t *testing.T) {
	t.Parallel()
	s, err := New(DefaultProfile())
	if err != nil {
		t.Fatal(err)
	}
	r := NewReader(s)
	for i := range maxReadings + 3 {
		r.Read(fmt.Sprintf("Text number %d.", i))
	}
	r.Read("Text number 4.")
	got := make([]string, 0, len(r.kept))
	for _, k := range r.kept {
		got = append(got, k.text)
	}
	want := []string{"Text number 4.", "Text number 6.", "Text number 5.", "Text number 3."}
	if !slices.Equal(got, want) {
		t.Errorf("kept %q, want %q", got, want)
	}
}
