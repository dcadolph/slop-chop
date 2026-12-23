/* What one finding means to a reader: whether it gets a mark, how its swap reads, and what
   keeping its word would keep. It holds no Obsidian state. */
"use strict";

const { isTell } = require("./chop");

// INVISIBLE matches text with nothing to see in it, so nothing to underline.
const INVISIBLE = /^[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]+$/;

// WORDS are the kinds of rule that catch a word or a phrase rather than a shape.
const WORDS = new Set(["word", "phrase", "replace", "drop", "spelling"]);

// LONG is how many characters of a match are shown before it is cut, unless told.
const LONG = 80;

// kind returns the class of rule behind a finding.
function kind(finding) {
  return finding.rule.split(":", 1)[0];
}

// isMarked reports whether a finding is underlined in the note.
function isMarked(finding) {
  return isTell(finding) && !finding.ignored && !INVISIBLE.test(finding.match);
}

// swap returns the match and its replacement as a reader sees them. A rule that cuts a phrase also
// takes the letter after it, to give it a capital, and that letter is no part of the tell.
function swap(finding) {
  const { match, replacement } = finding;
  const cuts = kind(finding) === "phrase" || kind(finding) === "drop";
  if (!cuts || replacement === undefined) return { match, replacement };
  const letter = replacement.toLowerCase();
  const takesNext = letter && match.length > letter.length && [...letter].length === 1;
  if (takesNext && match.toLowerCase().endsWith(letter)) {
    return { match: match.slice(0, -letter.length).trimEnd(), replacement: "" };
  }
  return replacement === "" ? { match: match.trimEnd(), replacement } : { match, replacement };
}

// clip returns text on one line, cut at a number of characters.
function clip(text, most = LONG) {
  const line = [...text.replace(/\s+/g, " ").trim()];
  return line.length <= most ? line.join("") : line.slice(0, most - 1).join("").trimEnd() + "…";
}

// keepable returns the word or phrase that keeping this tell would keep, or null for a shape.
function keepable(finding) {
  if (!WORDS.has(kind(finding))) return null;
  const at = finding.rule.indexOf(":");
  return (at < 0 ? finding.match : finding.rule.slice(at + 1)).replace(/\s+/g, " ").trim().toLowerCase();
}

// missedFixes says what a fix left undone because the note had changed there, or nothing.
function missedFixes(fixed, wanted) {
  if (fixed === 0) return "The note has changed here, so nothing was fixed.";
  return fixed < wanted ? `Fixed ${fixed} of ${wanted}. The note has changed at the rest.` : "";
}

module.exports = { INVISIBLE, clip, isMarked, keepable, kind, missedFixes, swap };
