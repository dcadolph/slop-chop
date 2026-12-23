package sanitize

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/google/go-cmp/cmp"
	"github.com/google/go-cmp/cmp/cmpopts"
)

// TestUTF16Spans checks that a span cut from the UTF-16 form of a text holds the match, with
// wide characters on either side of it.
func TestUTF16Spans(t *testing.T) {
	t.Parallel()
	tests := []struct {
		In         string
		Matches    []string
		WantResult []UTF16Span
	}{{ // Test 0: ASCII counts the same in both.
		In: "a robust plan", Matches: []string{"robust"}, WantResult: []UTF16Span{{Start: 2, End: 8}},
	}, { // Test 1: An emoji takes two units and four bytes.
		In: "😀 robust 😀", Matches: []string{"robust"}, WantResult: []UTF16Span{{Start: 3, End: 9}},
	}, { // Test 2: An accent takes one unit and two bytes.
		In: "café robust é", Matches: []string{"robust"}, WantResult: []UTF16Span{{Start: 5, End: 11}},
	}, { // Test 3: A combining accent is a unit of its own.
		In: "cafe\u0301 robust", Matches: []string{"robust"}, WantResult: []UTF16Span{{Start: 6, End: 12}},
	}, { // Test 4: Curly quotes take one unit and three bytes.
		In: "“robust” plan", Matches: []string{"robust"}, WantResult: []UTF16Span{{Start: 1, End: 7}},
	}, { // Test 5: A CRLF is two units.
		In: "one\r\nrobust\r\n", Matches: []string{"robust"}, WantResult: []UTF16Span{{Start: 5, End: 11}},
	}, { // Test 6: The match itself holds wide characters.
		In: "x — 😀y", Matches: []string{"—", "😀y"}, WantResult: []UTF16Span{{Start: 2, End: 3}, {Start: 4, End: 7}},
	}, { // Test 7: Findings may nest and share a start.
		In: "é one two", Matches: []string{"one two", "one", "two"},
		WantResult: []UTF16Span{{Start: 2, End: 9}, {Start: 2, End: 5}, {Start: 6, End: 9}},
	}, { // Test 8: No findings give no spans.
		In: "plain", Matches: nil, WantResult: nil,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			var findings []Finding
			for _, m := range test.Matches {
				findings = append(findings, Finding{Match: m, Offset: strings.Index(test.In, m)})
			}
			got, err := UTF16Spans(test.In, findings)
			if err != nil {
				t.Fatalf("UTF16Spans: %v", err)
			}
			if diff := cmp.Diff(test.WantResult, got, cmpopts.EquateEmpty()); diff != "" {
				t.Errorf("mismatch (-want +got):\n%s", diff)
			}
			units := utf16.Encode([]rune(test.In))
			for i, span := range got {
				if cut := string(utf16.Decode(units[span.Start:span.End])); cut != test.Matches[i] {
					t.Errorf("span %d holds %q, want %q", i, cut, test.Matches[i])
				}
			}
		})
	}
}

// TestUTF16SpansErrors checks that findings that do not fit the text are refused.
func TestUTF16SpansErrors(t *testing.T) {
	t.Parallel()
	tests := []struct {
		Want     error
		Findings []Finding
	}{{ // Test 0: Out of order.
		Findings: []Finding{{Match: "b", Offset: 1}, {Match: "a", Offset: 0}}, Want: ErrLocate,
	}, { // Test 1: Before the text.
		Findings: []Finding{{Match: "a", Offset: -1}}, Want: ErrLocate,
	}, { // Test 2: Past the end of the text.
		Findings: []Finding{{Match: "abc", Offset: 1}}, Want: ErrLocate,
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			if _, err := UTF16Spans("ab", test.Findings); !errors.Is(err, test.Want) {
				t.Errorf("got error %v, want %v", err, test.Want)
			}
		})
	}
}

// TestScoreInUTF16 checks that the worst window is cut from the UTF-16 form of a text as it is
// from the bytes, and that the score it came from keeps its byte offsets.
func TestScoreInUTF16(t *testing.T) {
	t.Parallel()
	s, err := New(DefaultProfile())
	if err != nil {
		t.Fatal(err)
	}
	text := strings.Repeat("Zoë fed the 🐈 at noon. "+testPlain, 40) + strings.Repeat(testSlop, 8)
	score := s.Score(text)
	if score.Worst == nil {
		t.Fatal("no worst window")
	}
	was := *score.Worst
	got := score.InUTF16(text).Worst
	units := utf16.Encode([]rune(text))
	cut := string(utf16.Decode(units[got.Offset : got.Offset+got.Length]))
	if want := text[was.Offset : was.Offset+was.Length]; cut != want {
		t.Errorf("cut %.40q, want %.40q", cut, want)
	}
	if *score.Worst != was {
		t.Errorf("the original moved to %+v from %+v", *score.Worst, was)
	}
	if one := s.Score(testSlop).InUTF16(testSlop); one.Worst != nil {
		t.Errorf("a short text has a worst window: %+v", *one.Worst)
	}
}
