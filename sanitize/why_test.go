package sanitize

import (
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

// TestVoiceReason checks that a word from the person's own lists says so, and that any other
// finding keeps the general sentence.
func TestVoiceReason(t *testing.T) {
	t.Parallel()
	const (
		prefers = "You prefer another word here."
		avoids  = "This word is on your Avoid list."
	)
	voice := Voice{
		Prefer: map[string]string{"Utilize": "employ", "very": "", "at the end of the day": "finally"},
		Avoid:  []string{"Synergy"},
	}
	s, err := New(DefaultProfile().WithVoice(voice))
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	tests := []struct {
		In         string
		WantReason string
	}{{ // Test 0: A preferred swap.
		In: "We utilize it.", WantReason: prefers,
	}, { // Test 1: A preferred cut.
		In: "It is very late.", WantReason: prefers,
	}, { // Test 2: A preferred phrase.
		In: "We left at the end of the day.", WantReason: prefers,
	}, { // Test 3: An avoided word.
		In: "We found synergy.", WantReason: avoids,
	}, { // Test 4: A word from the block list, not the person's.
		In: "A robust plan.", WantReason: whyReasons["word"],
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			found := s.Check(test.In)
			if len(found) != 1 {
				t.Fatalf("findings = %v, want one", found)
			}
			if diff := cmp.Diff(test.WantReason, voice.Reason(found[0])); diff != "" {
				t.Errorf("Reason(%q) mismatch (-want +got):\n%s", found[0].Rule, diff)
			}
		})
	}
}

// TestReasonsMatchWebApp checks that the web app's copy of the reasons is the same as this one,
// and that no reason says who may have written the text.
func TestReasonsMatchWebApp(t *testing.T) {
	t.Parallel()
	page, err := os.ReadFile("../docs/assets/app.js")
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	reasons := []string{Reason("double-space")}
	for cls := range whyReasons {
		reasons = append(reasons, Reason(cls))
	}
	cut, swap := "", "x"
	for _, f := range []Finding{{Rule: "word"}, {Rule: "word", Replacement: &cut}, {Rule: "word", Replacement: &swap}} {
		reasons = append(reasons, strings.TrimPrefix(Why(f), Reason(f.Rule)+" "))
	}
	for _, reason := range reasons {
		if !strings.Contains(string(page), `"`+reason+`"`) {
			t.Errorf("app.js is missing %q", reason)
		}
		for _, term := range []string{"model", "machine", "AI"} {
			if strings.Contains(reason, term) {
				t.Errorf("reason %q names %q", reason, term)
			}
		}
	}
}
