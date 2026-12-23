//go:build js && wasm

// Command wasm compiles the slop-chop rules engine for the browser. It registers a
// small set of functions on the JavaScript global object so slop-chop.com can chop
// text client side, with no server and no model.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"syscall/js"

	"github.com/dcadolph/slop-chop/internal/jsonutil"
	"github.com/dcadolph/slop-chop/internal/source"
	"github.com/dcadolph/slop-chop/rewrite/prompt"
	"github.com/dcadolph/slop-chop/sanitize"
)

// version is stamped by the Makefile at build time.
var version = "dev"

// ErrRequest marks a malformed call from the page, like a missing argument or JSON
// that does not decode.
var ErrRequest = errors.New("bad request")

// chopRequest is the payload slopChop accepts, decoded from its single JSON argument.
type chopRequest struct {
	// Text is the input to clean.
	Text string `json:"text"`
	// Profile is the full profile to apply. The page builds it, defaults included, so
	// the engine sees exactly what the settings panel shows.
	Profile sanitize.Profile `json:"profile"`
	// Presets names built-in presets merged on top, with the profile winning on any
	// conflict, matching the CLI's --preset flag.
	Presets []string `json:"presets"`
	// Voice is the personal layer, applied over the presets the way the CLI applies a voice
	// file, so every caller folds it with the engine's one mapping rather than its own copy.
	Voice sanitize.Voice `json:"voice"`
}

// profile resolves the request into the profile to run: the given profile, the presets
// merged under it, and then the voice on top.
func (r chopRequest) profile() (sanitize.Profile, error) {
	p := r.Profile
	if len(r.Presets) > 0 {
		merged, err := sanitize.ApplyPresets(p, r.Presets...)
		if err != nil {
			return sanitize.Profile{}, err
		}
		p = merged
	}
	return p.WithVoice(r.Voice), nil
}

// chopResult is what slopChop returns, encoded as JSON.
type chopResult struct {
	// Output is the cleaned text.
	Output string `json:"output"`
	// Findings lists every rule match against the original text.
	Findings []sanitize.Finding `json:"findings"`
	// Score rates the original text from 0 to 100 by how densely it carries the profile's
	// patterns. It is a lint result rather than a reading on who wrote the text.
	Score sanitize.Score `json:"score"`
	// ScoreAfter rates the cleaned output on the same scale, so the page can show how far
	// the chop moved the needle.
	ScoreAfter sanitize.Score `json:"scoreAfter"`
	// Remaining is what a check reports on the cleaned output: the tells no rule can
	// rewrite, left for the author. A finding with a replacement was fixed, so the page
	// counts those from Findings and these from here.
	Remaining []sanitize.Finding `json:"remaining"`
	// Band is the published range the original score falls in, so a caller that colors or
	// labels the score uses the engine's boundaries rather than its own copy of them.
	Band sanitize.Band `json:"band"`
	// BandAfter is the range the cleaned output's score falls in.
	BandAfter sanitize.Band `json:"bandAfter"`
}

// main registers the engine functions on the JavaScript global object and blocks
// forever, keeping the WASM instance alive for the page.
func main() {
	js.Global().Set("slopChop", js.FuncOf(chop))
	js.Global().Set("slopDefaults", js.FuncOf(defaults))
	js.Global().Set("slopPresets", js.FuncOf(presets))
	js.Global().Set("slopScore", js.FuncOf(scoreOnly))
	js.Global().Set("slopRewritePrompt", js.FuncOf(rewritePrompt))
	js.Global().Set("slopJudgePrompt", js.FuncOf(judgePrompt))
	js.Global().Set("slopVersion", js.FuncOf(engineVersion))
	js.Global().Set("slopEditor", js.FuncOf(editor))
	js.Global().Set("slopCheck", js.FuncOf(check))
	js.Global().Set("slopChoices", js.FuncOf(choices))
	select {}
}

// chop runs the rules pass. It takes one JSON string argument shaped like chopRequest
// and returns a JSON string shaped like chopResult, or {"error": "..."} when the
// request or the profile does not hold up.
func chop(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return errJSON(errors.Join(ErrRequest, errors.New("slopChop takes one JSON argument")))
	}
	var req chopRequest
	if err := json.Unmarshal([]byte(args[0].String()), &req); err != nil {
		return errJSON(errors.Join(ErrRequest, err))
	}
	profile, err := req.profile()
	if err != nil {
		return errJSON(err)
	}
	s, err := sanitizerFor(profile)
	if err != nil {
		return errJSON(err)
	}
	r := s.Review(req.Text)
	return marshal(chopResult{
		Output:     r.Output,
		Findings:   jsonutil.OrEmpty(r.Findings),
		Score:      r.Score.InUTF16(req.Text),
		ScoreAfter: r.ScoreAfter.InUTF16(r.Output),
		Remaining:  jsonutil.OrEmpty(r.Remaining),
		Band:       r.Score.Band(),
		BandAfter:  r.ScoreAfter.Band(),
	})
}

// maxEngines is how many compiled engines are kept. An editor needs one for its settings and
// perhaps another for a note that names its own preset, so a few cover every open note.
const maxEngines = 4

// engines holds the compiled engines by the settings they were built from. An editor sends the
// same settings on every check, and compiling them costs more than checking a short text. Calls
// from JavaScript arrive one at a time, so nothing guards the map.
//
//nolint:gochecknoglobals // A small cache for the life of the page.
var engines = make(map[string]*sanitize.Reader, maxEngines)

// engineFor returns the engine kept under key, or compiles the profile that build returns and
// keeps it. A full cache is emptied first, since settings that changed do not come back.
func engineFor(key string, build func() (sanitize.Profile, error)) (*sanitize.Reader, error) {
	if s, ok := engines[key]; ok {
		return s, nil
	}
	p, err := build()
	if err != nil {
		return nil, err
	}
	s, err := sanitize.New(p)
	if err != nil {
		return nil, err
	}
	if len(engines) >= maxEngines {
		clear(engines)
	}
	r := sanitize.NewReader(s)
	engines[key] = r
	return r, nil
}

// sanitizerFor returns the engine for a profile, reusing one already compiled from it.
func sanitizerFor(p sanitize.Profile) (*sanitize.Reader, error) {
	key, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	return engineFor("profile:"+string(key), func() (sanitize.Profile, error) { return p, nil })
}

// checkSettings is what a slopCheck caller chooses. It names the choices rather than carrying a
// whole profile, so a request stays small and the engine resolves the layers.
type checkSettings struct {
	// Presets names built-in presets, as the --preset flag does.
	Presets []string `json:"presets"`
	// Dialect picks a spelling variant. Empty leaves spelling alone.
	Dialect string `json:"dialect"`
	// Voice is the personal layer.
	Voice sanitize.Voice `json:"voice"`
}

// engine returns the compiled engine for the settings.
func (c checkSettings) engine() (*sanitize.Reader, error) {
	key, err := json.Marshal(c)
	if err != nil {
		return nil, err
	}
	layers := sanitize.Layers{Dialect: c.Dialect, Presets: c.Presets, Voice: c.Voice}
	return engineFor("settings:"+string(key), layers.Profile)
}

// checkRequest is the payload slopCheck accepts.
type checkRequest struct {
	// Text is the note to check.
	Text string `json:"text"`
	// Settings are the caller's choices.
	Settings checkSettings `json:"settings"`
	// Fix asks for the chopped text and what is left in it as well.
	Fix bool `json:"fix"`
	// Range reads one part of the text by itself, with the rest as context. The answer then has
	// findings and no score, since a score rates a whole text.
	Range *sanitize.UTF16Span `json:"range"`
	// Ignored are findings the writer chose to ignore. They are still listed, and the score of the
	// text leaves them out.
	Ignored []ignoredFinding `json:"ignored"`
}

// ignoredFinding names one finding of a text by its rule and place.
type ignoredFinding struct {
	// Rule is the rule that fired.
	Rule string `json:"rule"`
	sanitize.UTF16Span
}

// leaveOut scores the side of text again without the ignored findings, if it has any of them.
func (c *checkSide) leaveOut(s *sanitize.Reader, text string, ignored []ignoredFinding) {
	kept := make([]sanitize.Finding, 0, len(c.Findings))
	for _, f := range c.Findings {
		if !slices.Contains(ignored, ignoredFinding{Rule: f.Rule, UTF16Span: f.UTF16Span}) {
			kept = append(kept, f.Finding)
		}
	}
	if len(kept) == len(c.Findings) {
		return
	}
	c.Score = s.Rescore(text, c.Score, kept).InUTF16(text)
	c.Band = c.Score.Band()
}

// checkFinding is one finding with what an editor needs to mark and explain it.
type checkFinding struct {
	sanitize.Finding
	sanitize.UTF16Span
	// Weight is what the rule adds to the score. Zero is cleanup rather than a tell.
	Weight float64 `json:"weight"`
	// Reason says in plain words why the rule fired.
	Reason string `json:"reason"`
	// Heading reports that the finding sits in a heading, which a chop leaves alone.
	Heading bool `json:"heading"`
	// Patch is the change that fixes this finding alone. It is nil for a rule that only flags.
	Patch *checkPatch `json:"patch,omitempty"`
}

// checkPatch is a change to one stretch of a text, placed for an editor.
type checkPatch struct {
	// Start is the UTF-16 index where the stretch starts.
	Start int `json:"start"`
	// Was is the text of the stretch, so an editor can tell whether it still stands.
	Was string `json:"was"`
	// Text is what goes in its place.
	Text string `json:"text"`
}

// checkSide is the reading of one text: its findings and its score.
type checkSide struct {
	// Findings lists every rule match in text order.
	Findings []checkFinding `json:"findings"`
	// Score rates the text from 0 to 100, with its word count.
	Score sanitize.Score `json:"score"`
	// Band is the published range the score falls in.
	Band sanitize.Band `json:"band"`
}

// checkResult is what slopCheck returns, encoded as JSON.
type checkResult struct {
	checkSide
	// Output is the chopped text when Fix was asked for.
	Output *string `json:"output,omitempty"`
	// Edits turn the text into Output, in text order, when Fix was asked for.
	Edits []sanitize.Edit `json:"edits,omitempty"`
	// After is the reading of Output when Fix was asked for.
	After *checkSide `json:"after,omitempty"`
}

// readSide builds the reading of text from its findings and its score. The voice words the reasons.
func readSide(
	s *sanitize.Reader, voice sanitize.Voice, text string, found []sanitize.Finding, score sanitize.Score,
) (checkSide, error) {
	spans, err := sanitize.UTF16Spans(text, found)
	if err != nil {
		return checkSide{}, err
	}
	headings := sanitize.InHeading(text, found)
	findings := make([]checkFinding, len(found))
	for i, f := range found {
		findings[i] = checkFinding{
			Finding: f, UTF16Span: spans[i], Weight: s.Weight(f.Rule), Reason: voice.Reason(f),
			Heading: headings[i],
		}
		if p, ok := s.PatchFor(text, f); ok {
			// A patch starts at its match or a word before it, so the walk back is short.
			start := spans[i].Start - sanitize.UTF16Len(text[p.Offset:f.Offset])
			findings[i].Patch = &checkPatch{Start: start, Was: p.Was, Text: p.Text}
		}
	}
	return checkSide{Findings: findings, Score: score.InUTF16(text), Band: score.Band()}, nil
}

// check reads a note for an editor that marks it as it is written. It takes one JSON string
// argument shaped like checkRequest and returns a JSON string shaped like checkResult, or
// {"error": "..."} when the request or the settings do not hold up. The findings and the score
// come from one pass. A fix leaves headings alone, since other notes link to them by their text.
func check(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return errJSON(errors.Join(ErrRequest, errors.New("slopCheck takes one JSON argument")))
	}
	var req checkRequest
	if err := json.Unmarshal([]byte(args[0].String()), &req); err != nil {
		return errJSON(errors.Join(ErrRequest, err))
	}
	s, err := req.Settings.engine()
	if err != nil {
		return errJSON(err)
	}
	voice := req.Settings.Voice
	if req.Range != nil {
		from, to := sanitize.ByteOffset(req.Text, req.Range.Start), sanitize.ByteOffset(req.Text, req.Range.End)
		if from > to {
			return errJSON(errors.Join(ErrRequest, errors.New("range ends before it starts")))
		}
		side, err := readSide(s, voice, req.Text, s.CheckRange(req.Text, from, to), sanitize.Score{})
		if err != nil {
			return errJSON(err)
		}
		return marshal(checkResult{checkSide: side})
	}
	if !req.Fix {
		findings, score := s.Read(req.Text)
		side, err := readSide(s, voice, req.Text, findings, score)
		if err != nil {
			return errJSON(err)
		}
		side.leaveOut(s, req.Text, req.Ignored)
		return marshal(checkResult{checkSide: side})
	}
	r := s.ReviewBody(req.Text)
	before, err := readSide(s, voice, req.Text, r.Findings, r.Score)
	if err != nil {
		return errJSON(err)
	}
	before.leaveOut(s, req.Text, req.Ignored)
	after, err := readSide(s, voice, r.Output, r.Remaining, r.ScoreAfter)
	if err != nil {
		return errJSON(err)
	}
	return marshal(checkResult{
		checkSide: before, Output: &r.Output, Edits: sanitize.Edits(req.Text, r.Output), After: &after,
	})
}

// choicesResult is what slopChoices returns, encoded as JSON.
type choicesResult struct {
	// Presets are the built-in presets with what each does.
	Presets []sanitize.PresetInfo `json:"presets"`
	// Dialects are the spelling variants.
	Dialects []sanitize.Dialect `json:"dialects"`
}

// choices returns what a settings page offers, so the page holds no list of its own.
func choices(_ js.Value, _ []js.Value) any {
	return marshal(choicesResult{Presets: sanitize.Presets(), Dialects: sanitize.Dialects()})
}

// scoreResult is what slopScore returns, encoded as JSON.
type scoreResult struct {
	// Score rates the text on the same scale slopChop reports.
	Score sanitize.Score `json:"score"`
	// Band is the published range the score falls in.
	Band sanitize.Band `json:"band"`
}

// scoreOnly scores a text without fixing it. It takes the same JSON argument as slopChop
// and skips the rewrite and the second scoring pass, which is most of the work, so a
// caller that needs only the number pays for only the number.
func scoreOnly(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return errJSON(errors.Join(ErrRequest, errors.New("slopScore takes one JSON argument")))
	}
	var req chopRequest
	if err := json.Unmarshal([]byte(args[0].String()), &req); err != nil {
		return errJSON(errors.Join(ErrRequest, err))
	}
	profile, err := req.profile()
	if err != nil {
		return errJSON(err)
	}
	s, err := sanitizerFor(profile)
	if err != nil {
		return errJSON(err)
	}
	score := s.Score(req.Text)
	return marshal(scoreResult{Score: score.InUTF16(req.Text), Band: score.Band()})
}

// editorRequest is the payload slopEditor accepts. An editor hands over the raw contents of
// the files the command line would discover, and the engine layers them with the command
// line's own precedence, so the editor holds no copy of that rule.
type editorRequest struct {
	// Text is the document to check or fix.
	Text string `json:"text"`
	// As names the source type the document is read as, like .go or Makefile, so only its
	// comments are checked. Empty reads the document as prose.
	As string `json:"as"`
	// Fix asks for the fixed prose as well as the findings. It is ignored for source, whose
	// code a whole-document fix must never touch.
	Fix bool `json:"fix"`
	// Project is the raw JSON of the nearest .slop-chop.json, or empty when there is none.
	Project string `json:"project"`
	// Voice is the raw JSON of the personal voice file, or empty when there is none.
	Voice string `json:"voice"`
	// Presets names built-in presets, as the --preset flag does.
	Presets []string `json:"presets"`
	// Dialect overrides the profile's dialect when set.
	Dialect string `json:"dialect"`
}

// editorResult is what slopEditor returns, encoded as JSON.
type editorResult struct {
	// Findings lists every rule match against the document, offsets in bytes of its UTF-8.
	Findings []sanitize.Finding `json:"findings"`
	// Output is the fixed prose when Fix was asked for, and empty otherwise.
	Output string `json:"output,omitempty"`
	// Scanned is false when the document's source type has no comment syntax, so nothing
	// was read.
	Scanned bool `json:"scanned"`
}

// editor checks or fixes one document for an editor extension. It takes one JSON string
// argument shaped like editorRequest and returns a JSON string shaped like editorResult, or
// {"error": "..."} when the request, a profile file, or a voice file does not hold up.
func editor(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return errJSON(errors.Join(ErrRequest, errors.New("slopEditor takes one JSON argument")))
	}
	var req editorRequest
	if err := json.Unmarshal([]byte(args[0].String()), &req); err != nil {
		return errJSON(errors.Join(ErrRequest, err))
	}
	layers := sanitize.Layers{Dialect: req.Dialect, Presets: req.Presets}
	if req.Project != "" {
		p, err := sanitize.Load(strings.NewReader(req.Project))
		if err != nil {
			return errJSON(fmt.Errorf(".slop-chop.json: %w", err))
		}
		layers.Project = &p
	}
	if req.Voice != "" {
		v, err := sanitize.LoadVoice(strings.NewReader(req.Voice))
		if err != nil {
			return errJSON(fmt.Errorf("voice.json: %w", err))
		}
		layers.Voice = v
	}
	profile, err := layers.Profile()
	if err != nil {
		return errJSON(err)
	}
	s, err := sanitizerFor(profile)
	if err != nil {
		return errJSON(err)
	}
	if req.As != "" {
		findings, ok := source.CheckComments(s.Sanitizer, req.As, req.Text)
		if err := sanitize.Locate(req.Text, findings); err != nil {
			return errJSON(err)
		}
		return marshal(editorResult{Findings: jsonutil.OrEmpty(findings), Scanned: ok})
	}
	res := editorResult{Scanned: true}
	if req.Fix {
		res.Output, res.Findings = s.Fix(req.Text)
	} else {
		res.Findings = s.Check(req.Text)
	}
	res.Findings = jsonutil.OrEmpty(res.Findings)
	return marshal(res)
}

// defaults returns the built-in default profile as JSON, so the page can render the
// settings panel from the same source of truth the CLI uses.
func defaults(_ js.Value, _ []js.Value) any {
	return marshal(sanitize.DefaultProfile())
}

// presets returns the built-in preset names as a JSON array.
func presets(_ js.Value, _ []js.Value) any {
	return marshal(sanitize.PresetNames())
}

// rewritePrompt returns the system prompt for the model rewrite pass as
// {"system": "..."}. It takes the profile JSON so the profile's tone notes shape the
// prompt, exactly as they do in the CLI. The page sends the prompt to whichever model
// backend the user configured.
func rewritePrompt(_ js.Value, args []js.Value) any {
	if len(args) != 1 {
		return errJSON(errors.Join(ErrRequest, errors.New("slopRewritePrompt takes one JSON argument")))
	}
	var p sanitize.Profile
	if err := json.Unmarshal([]byte(args[0].String()), &p); err != nil {
		return errJSON(errors.Join(ErrRequest, err))
	}
	return marshal(map[string]string{"system": prompt.System(p.Tone, nil)})
}

// judgePrompt returns the system prompt for the meaning check as {"system": "..."},
// the same instruction the CLI's --verify pass sends.
func judgePrompt(_ js.Value, _ []js.Value) any {
	return marshal(map[string]string{"system": prompt.Judge()})
}

// engineVersion returns the stamped build version.
func engineVersion(_ js.Value, _ []js.Value) any {
	return version
}

// marshal encodes v as a JSON string for the page, falling back to an error payload
// when encoding fails.
func marshal(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return errJSON(err)
	}
	return string(b)
}

// errJSON wraps an error in the {"error": "..."} payload the page checks for.
func errJSON(err error) string {
	b, mErr := json.Marshal(map[string]string{"error": err.Error()})
	if mErr != nil {
		return `{"error":"encode failed"}`
	}
	return string(b)
}
