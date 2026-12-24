package sanitize

import (
	"testing"
)

// TestFixLeavesNamesAlone pins the cleanups to prose. Each line that must stay holds a name, a
// path, a command, or a table that one of them once changed.
func TestFixLeavesNamesAlone(t *testing.T) {
	t.Parallel()
	tests := []struct {
		In   string
		Want string
	}{
		{In: "Run go test ./... before a push."},                           // Test 0.
		{In: "It reads the .rst pages and a native .vsdx file."},           // Test 1.
		{In: "See README.md:131 and :253 for more."},                       // Test 2.
		{In: "Open the ?tab=pricing page."},                                // Test 3.
		{In: "It ships :tada: today, on .NET too."},                        // Test 4.
		{In: "The path is .../example-lib here."},                          // Test 5.
		{In: "| Name | Size |\n| :-- | --: |\n| One | 2 |"},                // Test 6.
		{In: "The check is a FAIL, not a SKIP."},                           // Test 7.
		{In: "This is a HANDOFF item."},                                    // Test 8.
		{In: "The branches wt-eng-a under test stay."},                     // Test 9.
		{In: "It extracts nothing; macOS keeps its own copy."},             // Test 10.
		{In: "Set the flag; controls.sh reads it."},                        // Test 11.
		{In: "That is one edit; describe(place) names it."},                // Test 12.
		{In: "It holds at 1.087; g26 does not."},                           // Test 13.
		{In: "| Name | Left |\n| --- | --- |\n| One | \u2014 |"},           // Test 14.
		{In: "Stop here , then go .", Want: "Stop here, then go."},         // Test 15.
		{In: "Is it done ?! Yes .", Want: "Is it done?! Yes."},             // Test 16.
		{In: "It rained; we stayed in.", Want: "It rained. We stayed in."}, // Test 17.
		{In: "It broke; it's fixed.", Want: "It broke. It's fixed."},       // Test 18.
		{In: "a RFC and an README", Want: "an RFC and a README"},           // Test 19.
		{In: "a API call", Want: "an API call"},                            // Test 20.
		{In: "| One \u2014 two | 3 |", Want: "| One, two | 3 |"},           // Test 21.
		{In: "> A line worth keeping.\n>\n> \u2014 A. Writer"},             // Test 22.
	}
	profile, err := ApplyPresets(DefaultProfile(), "cleaver")
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(profile)
	if err != nil {
		t.Fatal(err)
	}
	for testNum, test := range tests {
		want := test.Want
		if want == "" {
			want = test.In
		}
		if got, _ := s.Fix(test.In); got != want {
			t.Errorf("Test %d:\n got: %q\nwant: %q", testNum, got, want)
		}
	}
}
