package sanitize

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// TestHeadingRanges checks which lines read as headings.
func TestHeadingRanges(t *testing.T) {
	t.Parallel()
	tests := []struct {
		In         string
		WantResult []string
	}{{ // Test 0: A number sign heading is its line.
		In: "a\n## Two words\nb", WantResult: []string{"## Two words"},
	}, { // Test 1: A tag and an issue number are prose.
		In: "#tag here\nsee #42\n#######  seven", WantResult: nil,
	}, { // Test 2: Both underlines make a heading of the paragraph above.
		In: "One\n===\n\nTwo\nlines\n---\nb", WantResult: []string{"One\n===", "Two\nlines\n---"},
	}, { // Test 3: A rule after a blank line is not a heading.
		In: "a paragraph\n\n---\n\nmore", WantResult: nil,
	}, { // Test 4: A rule under a list or a table is not a heading.
		In: "- item\nmore\n---\n\n| a |\n---\n", WantResult: nil,
	}, { // Test 5: Front matter and code hold no headings.
		In: "---\ntitle: x\n---\n```\n# no\n```\n\n    # no\n", WantResult: nil,
	}, { // Test 6: A heading inside a quote or a list item counts.
		In: "> # Q\n\n- # L\n\n> T\n> ---\n", WantResult: []string{"> # Q", "- # L", "> T\n> ---"},
	}, { // Test 7: A rule that closes a quote is not a heading.
		In: "> quoted\n---\n", WantResult: nil,
	}, { // Test 8: The carriage return stays outside.
		In: "# A\r\nb\r\nC\r\n===\r\n", WantResult: []string{"# A", "b\r\nC\r\n==="},
	}, { // Test 9: Code inside a title does not hide the heading.
		In: "`code` title\n===\n# `x`", WantResult: []string{"`code` title\n===", "# `x`"},
	}, { // Test 10: No heading marker at all.
		In: "plain", WantResult: nil,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			var got []string
			for _, r := range headingRanges(test.In) {
				got = append(got, test.In[r[0]:r[1]])
			}
			if diff := cmp.Diff(test.WantResult, got, cmpopts.EquateEmpty()); diff != "" {
				t.Errorf("mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

// headingText is a note whose headings are full of tells, with tells beside each one.
const headingText = "# Delve into a robust plan — now;  then\n\nIn summary, we delve into it.\n" +
	"## In order to leverage synergy\nWe utilize a robust tool .\n\n" +
	"A pivotal, robust tapestry\n===\nThis is a testament to it — really.\n\n" +
	"In conclusion, a robust\nand seamless plan\n---\n\nI hope this helps!\n\n### Delve\n\nbody\n"

// TestKeepHeadings checks that a fix leaves each heading byte for byte under every preset, that
// the text around them is still fixed, and that a check still reports what is in them.
func TestKeepHeadings(t *testing.T) {
	t.Parallel()
	for _, preset := range PresetNames() {
		for _, newline := range []string{"\n", "\r\n"} {
			t.Run(fmt.Sprintf("%s %q", preset, newline), func(t *testing.T) {
				t.Parallel()
				p, err := ApplyPresets(DefaultProfile(), preset)
				if err != nil {
					t.Fatalf("ApplyPresets: %v", err)
				}
				base, err := New(p)
				if err != nil {
					t.Fatalf("New: %v", err)
				}
				in := strings.ReplaceAll(headingText, "\n", newline)
				out, findings := base.KeepHeadings().Fix(in)
				if diff := cmp.Diff(headingsOf(in), headingsOf(out)); diff != "" {
					t.Errorf("headings moved (-want +got):\n%s", diff)
				}
				if strings.Contains(out, "In summary") {
					t.Errorf("text between the headings was not fixed: %q", out)
				}
				if !slices.Contains(InHeading(in, findings), true) {
					t.Error("no finding was reported in a heading")
				}
				if plain, _ := base.Fix(in); plain == out {
					t.Error("KeepHeadings changed the sanitizer it was called on")
				}
			})
		}
	}
}

// headingsOf returns the text of each heading.
func headingsOf(text string) []string {
	var out []string
	for _, r := range headingRanges(text) {
		out = append(out, text[r[0]:r[1]])
	}
	return out
}
