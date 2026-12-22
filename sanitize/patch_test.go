package sanitize

import (
	"fmt"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

// patchSanitizer returns the engine an editor plugin runs by default.
func patchSanitizer(t *testing.T) *Sanitizer {
	t.Helper()
	p, err := Layers{Presets: []string{"cleaver"}, Dialect: string(DialectAmerican)}.Profile()
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(p)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// patched applies the patch of the finding that matches match.
func patched(t *testing.T, s *Sanitizer, text, match string) string {
	t.Helper()
	for _, f := range s.Check(text) {
		if f.Match != match {
			continue
		}
		p, ok := s.PatchFor(text, f)
		if !ok {
			t.Fatalf("%q only flags", match)
		}
		if got := text[p.Offset : p.Offset+len(p.Was)]; got != p.Was {
			t.Fatalf("patch covers %q, says %q", got, p.Was)
		}
		return text[:p.Offset] + p.Text + text[p.Offset+len(p.Was):]
	}
	t.Fatalf("%q not found in %q", match, text)
	return ""
}

// TestPatchFor checks that a patch fixes one finding, cleans up after itself, and leaves the
// rest of the line alone.
func TestPatchFor(t *testing.T) {
	t.Parallel()
	s := patchSanitizer(t)
	tests := []struct {
		Text       string
		Match      string
		WantResult string
	}{{ // Test 0: A plain swap keeps the other tell.
		Text: "We delve into a robust plan.", Match: "delve", WantResult: "We dig into a robust plan.",
	}, { // Test 1: The article follows the new word.
		Text: "It is an incredible, robust idea; it works.", Match: "robust",
		WantResult: "It is an incredible, solid idea; it works.",
	}, { // Test 2: The article before a swap is corrected.
		Text: "We found an utilize here.", Match: "utilize", WantResult: "We found a use here.",
	}, { // Test 3: Cleanup the text already needed stays, touching the swap or not.
		Text: "a  plan is robust; it works , well.", Match: "robust",
		WantResult: "a  plan is solid; it works , well.",
	}, { // Test 4: A dash with spaces around it leaves one comma and one space.
		Text: "A plan — it works — well.", Match: "—", WantResult: "A plan, it works — well.",
	}, { // Test 5: A cut opener hands its capital on, on its own line only.
		Text: "one  two\nIn summary, we ship.\nthree  four", Match: "In summary, w",
		WantResult: "one  two\nWe ship.\nthree  four",
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			if diff := cmp.Diff(test.WantResult, patched(t, s, test.Text, test.Match)); diff != "" {
				t.Errorf("mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

// TestPatchForFlag checks that a finding with no replacement has no patch.
func TestPatchForFlag(t *testing.T) {
	t.Parallel()
	if _, ok := patchSanitizer(t).PatchFor("x", Finding{Match: "x"}); ok {
		t.Error("a flag has a patch")
	}
}

// TestPatchForAgreesWithFix checks every swap of the preset against Fix, on a text where it is
// the only finding.
func TestPatchForAgreesWithFix(t *testing.T) {
	t.Parallel()
	s := patchSanitizer(t)
	p, err := Layers{Presets: []string{"cleaver"}}.Profile()
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, swaps := range []map[string]string{p.WordReplace, p.PhraseReplace} {
		for from := range swaps {
			for _, frame := range []string{"We saw a %s thing.", "They %s, then went home."} {
				text := fmt.Sprintf(frame, strings.TrimSpace(from))
				out, found := s.Fix(text)
				if len(found) != 1 || found[0].Replacement == nil {
					continue
				}
				checked++
				if got := patched(t, s, text, found[0].Match); got != out {
					t.Errorf("%q: patch gives %q, fix gives %q", text, got, out)
				}
			}
		}
	}
	if checked < 100 {
		t.Errorf("only %d swaps were checked", checked)
	}
}

// TestCheckRange checks that one paragraph reads as it does within the whole note.
func TestCheckRange(t *testing.T) {
	t.Parallel()
	s := patchSanitizer(t)
	text := "---\ntitle: a robust plan\n---\n\n😀 We delve into `robust` code.\n\n```\nwe utilize\n\na robust plan\n```\n\nWe utilize it.\n"
	paragraph := 0
	for part := range strings.SplitSeq(text, "\n\n") {
		from := paragraph
		to := from + len(part)
		paragraph = to + 2
		var want []Finding
		for _, f := range s.Check(text) {
			if f.Offset >= from && f.Offset < to {
				want = append(want, f)
			}
		}
		got := s.CheckRange(text, from, to)
		for i := range got {
			got[i].order = 0
		}
		for i := range want {
			want[i].order = 0
		}
		if diff := cmp.Diff(want, got, cmp.AllowUnexported(Finding{})); diff != "" && len(got)+len(want) > 0 {
			t.Errorf("%q mismatch (-want +got):\n%s", part, diff)
		}
	}
}

// TestByteOffset checks that indexes convert back beside characters of every width.
func TestByteOffset(t *testing.T) {
	t.Parallel()
	text := "a😀é日b"
	for i := range text {
		if got := ByteOffset(text, UTF16Len(text[:i])); got != i {
			t.Errorf("offset %d came back as %d", i, got)
		}
	}
	if got := ByteOffset(text, 2); got != 1 {
		t.Errorf("an index inside the emoji gave %d, want 1", got)
	}
	if got := ByteOffset(text, 99); got != len(text) {
		t.Errorf("an index past the end gave %d, want %d", got, len(text))
	}
}
