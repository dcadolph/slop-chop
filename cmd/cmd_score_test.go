package cmd

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

	"github.com/dcadolph/slop-chop/sanitize"
)

// TestScoreStdout checks that score prints a bare integer for stdin input.
func TestScoreStdout(t *testing.T) {
	stdout, _, err := runCLI(t, []string{"score"}, "We leverage cutting-edge synergy to revolutionize.")
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
	if strings.TrimSpace(stdout) == "" {
		t.Fatalf("stdout = %q, want a score", stdout)
	}
}

// TestScoreJSON checks that score --json reports the value and the density fields.
func TestScoreJSON(t *testing.T) {
	stdout, _, err := runCLI(t, []string{"score", "--json"}, "We leverage robust synergy.")
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
	for _, want := range []string{`"value"`, `"tells"`, `"tellsPer100"`, `"cadenceCv"`} {
		if !strings.Contains(stdout, want) {
			t.Errorf("stdout = %q, want field %q", stdout, want)
		}
	}
}

// TestScoreMaxGate checks that --max fails the run when the score is above the gate and
// passes when it is at or below.
func TestScoreMaxGate(t *testing.T) {
	dirty := "We leverage cutting-edge synergy to revolutionize a robust, seamless paradigm."
	if _, _, err := runCLI(t, []string{"score", "--max", "10"}, dirty); !errors.Is(err, errFindings) {
		t.Errorf("over-gate err = %v, want errFindings", err)
	}
	clean := "The dog barked at the mail truck. Rain fell all day."
	if _, _, err := runCLI(t, []string{"score", "--max", "90"}, clean); err != nil {
		t.Errorf("under-gate err = %v, want nil", err)
	}
}

// TestScoreFiles checks the multi-file path: each file gets its own prefixed score line,
// and one file over the gate fails the whole run.
func TestScoreFiles(t *testing.T) {
	dir := t.TempDir()
	clean := writeTemp(t, dir, "clean.md", "The dog barked at the mail truck. Rain fell all day.")
	dirty := writeTemp(t, dir, "dirty.md",
		"We leverage cutting-edge synergy to revolutionize a robust, seamless paradigm.")

	stdout, _, err := runCLI(t, []string{"score", clean, dirty}, "")
	if err != nil {
		t.Fatalf("err = %v, want nil without a gate", err)
	}
	if !strings.Contains(stdout, clean+": ") || !strings.Contains(stdout, dirty+": ") {
		t.Errorf("stdout = %q, want a prefixed line per file", stdout)
	}

	if _, _, err := runCLI(t, []string{"score", "--max", "10", clean, dirty}, ""); !errors.Is(err, errFindings) {
		t.Errorf("gated err = %v, want errFindings when one file is over", err)
	}
}

// TestScoreWorstPart checks that a clean text with one bad part says where the part starts, and
// that a text without one keeps its single line.
func TestScoreWorstPart(t *testing.T) {
	plain := strings.Repeat("The kettle is on. Ana left the keys under the blue pot, and the dog has "+
		"been fed. Bring the ladder back on Friday, and tell Ben that the gate still sticks.\n\n", 80)
	slop := strings.Repeat("In summary, community gardens play a pivotal role in our town. Moreover, we "+
		"leverage a robust plan to foster connection, and we delve into every bed with care.\n\n", 8)
	stdout, _, err := runCLI(t, []string{"score"}, plain+slop+plain)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(stdout), "\n")
	if len(lines) != 2 || !strings.Contains(lines[0], "mostly clean") {
		t.Fatalf("stdout = %q, want a mostly clean line and the worst part", stdout)
	}
	var value, line int
	if _, err := fmt.Sscanf(lines[1], "worst part: %d, from line %d", &value, &line); err != nil {
		t.Fatalf("line %q: %v", lines[1], err)
	}
	if value < 55 || line < 150 || line > 176 {
		t.Errorf("worst part %d from line %d, want at least 55 near line 161", value, line)
	}
	stdout, _, err = runCLI(t, []string{"score"}, plain)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(stdout, "\n") != 1 || !strings.Contains(stdout, "reads clean") {
		t.Errorf("stdout = %q, want one line that reads clean", stdout)
	}
}

// TestScoreJSONMultiFile checks that --json refuses more than one file.
func TestScoreJSONMultiFile(t *testing.T) {
	dir := t.TempDir()
	a := writeTemp(t, dir, "a.md", "text")
	b := writeTemp(t, dir, "b.md", "text")
	if _, _, err := runCLI(t, []string{"score", "--json", a, b}, ""); err == nil {
		t.Error("score --json with two files returned nil, want an error")
	}
}

// TestScoreByParagraph checks that --by-paragraph scores each paragraph on its own with
// its starting line, and that --max gates on the hottest paragraph rather than the
// diluted whole.
func TestScoreByParagraph(t *testing.T) {
	// The filler varies its sentence length the way ordinary prose does. An earlier
	// version of this fixture repeated one sentence thirteen times, which drove the
	// rhythm signal to its floor and failed the whole-document gate below for a reason
	// this test is not about.
	filler := []string{
		"It rained hard all morning and then stopped without warning.",
		"She read the whole report on the train, made notes in the margin, argued with " +
			"one footnote for a page and a half, and got off at the wrong stop because of it.",
		"The dog barked twice at the gate and then went back to sleep.",
		"Nobody had told him the meeting moved, so he sat in an empty room for twenty " +
			"minutes before anyone thought to check on him.",
		"That was Tuesday, and the week did not improve from there.",
		"The yard held water until evening and the gate swelled shut, which is why the " +
			"delivery went back to the depot without anyone signing for it.",
	}
	parts := []string{
		"The mail arrived late and nobody minded much at all today.",
		"In summary, we leverage comprehensive synergy to seamlessly revolutionize robust workflows.",
	}
	for i := 0; i < 12; i++ {
		parts = append(parts, filler[i%len(filler)])
	}
	doc := strings.Join(parts, "\n\n")
	dir := t.TempDir()
	path := writeTemp(t, dir, "mixed.md", doc)

	stdout, _, err := runCLI(t, []string{"score", "--by-paragraph", path}, "")
	if err != nil {
		t.Fatalf("err = %v, want nil without a gate", err)
	}
	lines := strings.Split(strings.TrimSpace(stdout), "\n")
	if len(lines) != 14 {
		t.Fatalf("lines = %d, want 14 (%q)", len(lines), stdout)
	}
	if !strings.Contains(lines[1], path+":3:") || !strings.Contains(lines[1], "dense with tells") {
		t.Errorf("slop paragraph = %q, want line 3 in the densest band", lines[1])
	}
	for i, l := range lines {
		if i != 1 && !strings.Contains(l, "reads clean") {
			t.Errorf("human paragraph %d = %q, want clean", i, l)
		}
	}

	// The whole document dilutes below the gate; the paragraph view does not.
	if _, _, err := runCLI(t, []string{"score", "--max", "50", path}, ""); err != nil {
		t.Fatalf("whole-doc gate: err = %v, want nil (diluted)", err)
	}
	if _, _, err := runCLI(t, []string{"score", "--by-paragraph", "--max", "50", path}, ""); !errors.Is(err, errFindings) {
		t.Errorf("by-paragraph gate: err = %v, want errFindings on the hot paragraph", err)
	}
}

// TestAttackCLI drives the attack command: the report, the JSON shape, the flag
// conflicts, and that -w rewrites the file with the attacked text.
func TestAttackCLI(t *testing.T) {
	dir := t.TempDir()
	slop := "In summary, we leverage robust synergy. It's not just fast, it's smart."
	path := writeTemp(t, dir, "slop.md", slop)

	stdout, _, err := runCLI(t, []string{"attack", path}, "")
	if err != nil {
		t.Fatalf("attack: %v", err)
	}
	for _, want := range []string{"evaded", "held", "by class:", "structural"} {
		if !strings.Contains(stdout, want) {
			t.Errorf("stdout = %q, want it to hold %q", stdout, want)
		}
	}

	// -w replaces the file with the evasive text, which is how an adversarial corpus
	// gets built.
	if _, _, err := runCLI(t, []string{"attack", "-w", path}, ""); err != nil {
		t.Fatalf("attack -w: %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(after) == slop {
		t.Error("attack -w left the file unchanged")
	}
	if strings.Contains(string(after), "leverage") {
		t.Errorf("attacked file still holds the buzzword: %q", after)
	}

	// The JSON carries the same report for a pipeline.
	stdout, _, err = runCLI(t, []string{"attack", "--json", path}, "")
	if err != nil {
		t.Fatalf("attack --json: %v", err)
	}
	var res sanitize.AttackResult
	if err := json.Unmarshal([]byte(stdout), &res); err != nil {
		t.Fatalf("decode %q: %v", stdout, err)
	}
	if res.Text == "" {
		t.Error("json report carried no text")
	}

	// The flag conflicts match fix's, so one mental model covers both.
	if _, _, err := runCLI(t, []string{"attack", "-w"}, "text"); err == nil {
		t.Error("attack -w with no file returned no error")
	}
	if _, _, err := runCLI(t, []string{"attack", "-w", "--json", path}, ""); err == nil {
		t.Error("attack -w --json returned no error")
	}
}
