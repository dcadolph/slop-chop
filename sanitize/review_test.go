package sanitize

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

// TestRescore checks that leaving findings out of a score takes their weight away and never raises
// the value.
func TestRescore(t *testing.T) {
	t.Parallel()
	calm := strings.Repeat("The cat sat on the mat and looked out at the rain for a while. ", 3)
	tests := []struct {
		In      string
		Weights map[string]float64
	}{{ // Test 0: Ordinary tells and a repeat.
		In: calm + "We delve into a robust plan. They delve too.",
	}, { // Test 1: Two rules start at the same letter, and the second to be read is the heavier.
		In: calm + "Needless to say, it rained.",
	}, { // Test 2: The same, with the phrase the heavier.
		In: calm + "Needless to say, it rained.", Weights: map[string]float64{"phrase": 9},
	}, { // Test 3: The same, with the shape the heavier.
		In: calm + "Needless to say, it rained.", Weights: map[string]float64{"structural": 9},
	}}
	for testNum, test := range tests {
		t.Run(fmt.Sprintf("test %d", testNum), func(t *testing.T) {
			t.Parallel()
			p := DefaultProfile()
			p.ScoreWeights = test.Weights
			s, err := New(p)
			if err != nil {
				t.Fatal(err)
			}
			findings, was := s.Read(test.In)
			if len(findings) < 2 {
				t.Fatalf("found %d tells, want at least 2", len(findings))
			}
			for i, f := range findings {
				got := s.Rescore(test.In, was, slices.Delete(slices.Clone(findings), i, i+1))
				if got.Value > was.Value {
					t.Errorf("ignoring %s raised the score from %d to %d", f.Rule, was.Value, got.Value)
				}
			}
			none := s.Rescore(test.In, was, nil)
			habits := none.Hedging + none.Weighing + none.Drumbeat + none.Tails + none.Clauses + none.Cadence
			if none.Density != 0 || none.Evidence != 0 || none.Tells != 0 || none.Value > habits+1 {
				t.Errorf("with every tell ignored the score is %+v, want habits only", none)
			}
		})
	}
}
