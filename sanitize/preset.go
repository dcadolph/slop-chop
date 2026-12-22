package sanitize

import (
	"cmp"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"maps"
	"slices"
	"strings"
)

// presetFS holds the built-in preset profiles.
//
//go:embed presets/*.json
var presetFS embed.FS

// ApplyPresets merges the named built-in presets into p and returns the result. A preset
// only fills entries p does not already set, so an explicit profile always wins over a
// preset. An unknown name is an error that lists the presets that exist.
func ApplyPresets(p Profile, names ...string) (Profile, error) {
	for _, name := range names {
		pack, err := loadPreset(name)
		if err != nil {
			return Profile{}, err
		}
		p = p.withPreset(pack)
	}
	return p, nil
}

// loadPreset returns the built-in preset profile by name.
func loadPreset(name string) (Profile, error) {
	data, err := presetFS.ReadFile("presets/" + name + ".json")
	if err != nil {
		return Profile{}, fmt.Errorf("%w: %q: have %s", ErrPreset, name, strings.Join(PresetNames(), ", "))
	}
	var p Profile
	if err := json.Unmarshal(data, &p); err != nil {
		return Profile{}, fmt.Errorf("%w: %q: %w", ErrPreset, name, err)
	}
	return p, nil
}

// PresetNames lists the built-in preset names, sorted.
func PresetNames() []string {
	entries, err := fs.ReadDir(presetFS, "presets")
	if err != nil {
		return nil
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, strings.TrimSuffix(e.Name(), ".json"))
	}
	slices.Sort(names)
	return names
}

// presetAbout says in one sentence what each built-in preset does, for a settings page.
//
//nolint:gochecknoglobals // Immutable lookup.
var presetAbout = map[string]string{
	"academic":   "Swaps the stock phrasing of papers and essays for plain wording.",
	"cleaver":    "The strongest cut. Swaps buzzwords for plain words instead of only flagging them.",
	"corporate":  "Swaps office jargon for plain wording.",
	"marketing":  "Swaps the stock phrasing of ads and landing pages for plain wording.",
	"no-dashes":  "Turns every dash used as an em dash into a comma.",
	"plain":      "Turns formal, wordy phrasing into plain English.",
	"procedure":  "For instructions. Flags long sentences and steps in the passive voice.",
	"typography": "Keeps typeset dashes, curly quotes, and ellipses.",
}

// PresetInfo names a built-in preset and says what it does.
type PresetInfo struct {
	// Name is the name ApplyPresets takes.
	Name string `json:"name"`
	// About is one sentence on what the preset does.
	About string `json:"about"`
}

// Presets lists the built-in presets with what each does, sorted by name.
func Presets() []PresetInfo {
	names := PresetNames()
	infos := make([]PresetInfo, len(names))
	for i, name := range names {
		infos[i] = PresetInfo{Name: name, About: presetAbout[name]}
	}
	return infos
}

// withPreset returns p with pack merged in. Maps take pack's entries where p has none, and
// slices take the union, so p always wins on a conflict. Booleans, tone, and dialect stay
// as p has them, since a preset adds rules rather than forcing settings. Flag patterns
// merge like any other map, so a preset can carry a structural rule of its own. A sentence
// length limit fills only a limit p leaves at zero, and a preset can switch the step voice
// rule on, since that adds a rule rather than forcing a setting.
func (p Profile) withPreset(pack Profile) Profile {
	p.CharReplace = mergeMap(p.CharReplace, pack.CharReplace)
	p.PhraseReplace = mergeMap(p.PhraseReplace, pack.PhraseReplace)
	p.WordReplace = mergeMap(p.WordReplace, pack.WordReplace)
	p.RegexReplace = mergeMap(p.RegexReplace, pack.RegexReplace)
	p.FlagPatterns = mergeMap(p.FlagPatterns, pack.FlagPatterns)
	p.BlockWords = mergeSlice(p.BlockWords, pack.BlockWords)
	p.BlockAlways = mergeSlice(p.BlockAlways, pack.BlockAlways)
	p.Allow = mergeSlice(p.Allow, pack.Allow)
	limit, add := &p.SentenceLength, pack.SentenceLength
	limit.Step = cmp.Or(limit.Step, add.Step)
	limit.Description = cmp.Or(limit.Description, add.Description)
	p.StepVoice = p.StepVoice || pack.StepVoice
	return p
}

// mergeMap returns the union of base and add with base winning on a shared key. It returns
// base unchanged when add is empty.
func mergeMap(base, add map[string]string) map[string]string {
	if len(add) == 0 {
		return base
	}
	out := make(map[string]string, len(base)+len(add))
	maps.Copy(out, add)
	maps.Copy(out, base)
	return out
}

// mergeSlice returns the union of base and add in order, dropping duplicates. It returns
// base unchanged when add is empty.
func mergeSlice(base, add []string) []string {
	if len(add) == 0 {
		return base
	}
	seen := make(map[string]bool, len(base)+len(add))
	out := make([]string, 0, len(base)+len(add))
	for _, v := range slices.Concat(base, add) {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}
