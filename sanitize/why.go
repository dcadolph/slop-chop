package sanitize

import (
	"slices"
	"strings"
)

// whyReasons says in plain words why each class of rule fires: what the words do to a reader,
// never who may have written them. The web app carries the same sentences in its findings
// panel, so a finding reads the same on every surface.
//
//nolint:gochecknoglobals // Immutable lookup.
var whyReasons = map[string]string{
	"word":       "An overused word that has stopped saying much.",
	"phrase":     "A stock phrase. Readers have seen it so often that they skim past it.",
	"char":       "A character that gets tidied. Only em-dashes and invisible characters count toward the score.",
	"structural": "A stock sentence pattern. It sounds polished but adds little.",
	"replace":    "Overused in stock writing. A plainer word does the job.",
	"drop":       "Filler. The sentence says the same thing without it.",
	"case":       "Your voice fixes how this word is capitalized.",
	"regex":      "One of your own regex rules.",
	"spelling":   "The dialect setting enforces this spelling.",
	"length":     "This sentence is longer than the limit you set. It doesn't count toward the score.",
	"voice":      "A step in the passive voice. Procedures read best as an instruction: say who does what.",
}

// Reason says in plain words why a rule of this name fires. It is the sentence Why opens
// with, carried by the rule's class rather than by any one finding.
func Reason(rule string) string {
	cls, _, _ := strings.Cut(rule, ":")
	if reason, ok := whyReasons[cls]; ok {
		return reason
	}
	return "Tidying only. It doesn't count toward the score."
}

// Reason says why the finding fired for someone with this voice. A word from the voice's own
// lists says so, since the general sentence would be untrue of a word they chose.
func (v Voice) Reason(f Finding) string {
	cls, name, named := strings.Cut(f.Rule, ":")
	if !named {
		// Word swaps share one rule, so only the match says which word it caught.
		name = f.Match
	}
	name = strings.Join(strings.Fields(name), " ")
	listed := func(entry string) bool { return strings.EqualFold(strings.TrimSpace(entry), name) }
	switch cls {
	case "replace", "drop", "phrase":
		for from := range v.Prefer {
			if listed(from) {
				return "You prefer another word here."
			}
		}
	case "word":
		if slices.ContainsFunc(v.Avoid, listed) {
			return "This word is on your Avoid list."
		}
	}
	return Reason(f.Rule)
}

// Why says in plain words why the finding fired and what happens to it, so a reader never
// has to decode a rule name. The class carries the reason and the replacement carries the
// action.
func Why(f Finding) string {
	reason := Reason(f.Rule)
	switch {
	case f.Replacement == nil:
		return reason + " There's no automatic fix, so the rewording is yours."
	case *f.Replacement == "":
		return reason + " The fix removes it."
	}
	return reason + " The fix swaps it."
}
