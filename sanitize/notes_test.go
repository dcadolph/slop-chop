package sanitize

import (
	"fmt"
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

// TestNoteMarkup checks that note-app syntax is left alone while the prose around it is
// still chopped.
func TestNoteMarkup(t *testing.T) {
	t.Parallel()
	s := cleaverSanitizer(t)
	tests := []struct {
		In   string
		Want string
	}{{ // Test 0: A wikilink target names a file.
		In:   "See [[A Robust — Plan]] for a robust plan.",
		Want: "See [[A Robust — Plan]] for a solid plan.",
	}, { // Test 1: A wikilink alias is visible prose.
		In:   "See [[Robust; Plan|a robust plan]] now.",
		Want: "See [[Robust; Plan|a solid plan]] now.",
	}, { // Test 2: An escaped pipe inside a table still splits target from alias.
		In:   `| [[Robust — X\|a robust x]] | y |`,
		Want: `| [[Robust — X\|a solid x]] | y |`,
	}, { // Test 3: An embed is protected whole.
		In:   "![[robust — diagram.png|robust]]",
		Want: "![[robust — diagram.png|robust]]",
	}, { // Test 4: Tags, nested and hyphenated, side by side.
		In:   "A robust note #robust #project/robust #leverage-it",
		Want: "A solid note #robust #project/robust #leverage-it",
	}, { // Test 5: A heading is prose, not a tag.
		In:   "# A robust heading",
		Want: "# A solid heading",
	}, { // Test 6: A block id is a link target.
		In:   "A robust line. ^robust-id",
		Want: "A solid line. ^robust-id",
	}, { // Test 7: A footnote reference must keep matching its definition.
		In:   "A robust claim.[^robust]",
		Want: "A solid claim.[^robust]",
	}, { // Test 8: A callout type picks the callout, and its title is prose.
		In:   "> [!robust]- A robust title",
		Want: "> [!robust]- A solid title",
	}, { // Test 9: A comment may hold plugin settings and may span lines.
		In:   "%% robust; settings\nleverage %%\n\nA robust line.",
		Want: "%% robust; settings\nleverage %%\n\nA solid line.",
	}, { // Test 10: A field that fills a line is data.
		In:   "status:: robust; ready\n- [ ] effort:: robust\n\nA robust line.",
		Want: "status:: robust; ready\n- [ ] effort:: robust\n\nA solid line.",
	}, { // Test 11: Bracketed fields are data.
		In:   "A robust task [quality:: robust] (kind:: robust).",
		Want: "A solid task [quality:: robust] (kind:: robust).",
	}, { // Test 12: Math, inline and block.
		In:   "A robust sum $a — b$ here.\n\n$$\nx; robust — y\n$$",
		Want: "A solid sum $a — b$ here.\n\n$$\nx; robust — y\n$$",
	}, { // Test 13: Two prices are not a formula.
		In:   "It costs $5 for a robust plan and $10 more.",
		Want: "It costs $5 for a solid plan and $10 more.",
	}, { // Test 14: Template code.
		In:   `<%* await robust("a — b"); leverage() %> a robust line.`,
		Want: `<%* await robust("a — b"); leverage() %> a solid line.`,
	}, { // Test 15: HTML attributes are syntax and the text between tags is prose.
		In:   `<span class="robust; x">a robust line</span>`,
		Want: `<span class="robust; x">a solid line</span>`,
	}, { // Test 16: Windows line endings.
		In:   "A robust line. ^robust-id\r\nkind:: robust\r\n",
		Want: "A solid line. ^robust-id\r\nkind:: robust\r\n",
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			got, _ := s.Fix(test.In)
			if diff := cmp.Diff(test.Want, got); diff != "" {
				t.Errorf("Fix mismatch (-want +got):\n%s", diff)
			}
		})
	}
}

// TestNoteMarkupSurvivesEveryPreset plants tells in every kind of note markup and checks that
// no preset, alone or stacked with the rest, changes a byte of any of it.
func TestNoteMarkupSurvivesEveryPreset(t *testing.T) {
	t.Parallel()
	spans := []string{
		"[[A Robust — Plan; Leverage]]", "![[comprehensive — robust.png|leverage]]",
		"#robust", "#delve/leverage-it", "[^robust]", "%% robust — in summary; delve %%",
		"[status:: robust — ready; leverage]", "(kind:: comprehensive; delve)",
		"$robust — leverage; x$", "<% robust — leverage; x() %>",
		`<a title="robust — leverage; x">`,
	}
	sets := [][]string{PresetNames()}
	for _, name := range PresetNames() {
		sets = append(sets, []string{name})
	}
	for setNum, set := range sets {
		t.Run(fmt.Sprintf("test %d", setNum), func(t *testing.T) {
			t.Parallel()
			p, err := ApplyPresets(DefaultProfile(), set...)
			if err != nil {
				t.Fatalf("ApplyPresets: %v", err)
			}
			s, err := New(p)
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			for _, span := range spans {
				in := "In summary, we delve into " + span + " and leverage " + span + "; it works."
				got, _ := s.Fix(in)
				if n := strings.Count(got, span); n != 2 {
					t.Errorf("presets %v: %q appears %d times, want 2, in %q", set, span, n, got)
				}
			}
		})
	}
}

// cleaverSanitizer returns a Sanitizer for the default profile under the cleaver preset.
func cleaverSanitizer(t *testing.T) *Sanitizer {
	t.Helper()
	p, err := ApplyPresets(DefaultProfile(), "cleaver")
	if err != nil {
		t.Fatalf("ApplyPresets: %v", err)
	}
	s, err := New(p)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return s
}
