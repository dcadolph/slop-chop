/* The same swap, wherever it is made: the changes of many notes, grouped by what they do. It holds no
   Obsidian state. */
"use strict";

const { READY, WAITING } = require("./batch");
const { Chop, applyChanges, canFix, touches } = require("./chop");
const { INVISIBLE, clip, kind, swap } = require("./tell");

// TIDY names the cleanup whose text says little by itself, by its rule.
const TIDY = {
  "double-space": "Extra spaces",
  "space-before-punct": "Space before punctuation",
  "orphan-comma": "Stray commas",
  "comma-before-stop": "Stray commas",
  "comma-run": "Stray commas",
  article: "a or an",
};

// flat returns text on one line with nothing around it.
const flat = (text) => text.replace(/\s+/g, " ").trim();

// label returns what a swap reads as: a name, or the words taken out and the words put in.
function label(match, replacement) {
  if (INVISIBLE.test(match)) return { name: "Invisible characters" };
  if (flat(match) === "") return { name: flat(replacement) === "" ? "Unusual spaces" : `Added ${clip(replacement)}` };
  return { was: flat(match), now: flat(replacement) };
}

// labelOf returns the label of a finding that has a fix.
function labelOf(finding) {
  const name = TIDY[kind(finding)];
  if (name) return { name };
  const { match, replacement } = swap(finding);
  return label(match, replacement);
}

// made returns the findings whose own fix is used. A phrase wins over a word inside it.
function made(findings) {
  const fixes = findings.filter(canFix);
  const inside = (a, b) => a.start >= b.start && a.end <= b.end;
  return fixes.filter((f, i) => !fixes.some((g, j) => i !== j && inside(f, g) && (!inside(g, f) || j < i)));
}

// placesIn returns the swaps of one plan as pairs of a label and the indexes of its edits. An edit that
// joins two swaps is a place of both.
function placesIn({ text, edits, found }) {
  const out = [];
  const named = new Set();
  for (const finding of made(found.findings)) {
    const at = edits.map((e, i) => (touches(e, finding) ? i : -1)).filter((i) => i >= 0);
    if (at.length > 0) out.push([labelOf(finding), at]);
    for (const i of at) named.add(i);
  }
  edits.forEach((e, i) => {
    if (!named.has(i)) out.push([label(text.slice(e.start, e.end), e.text), [i]]);
  });
  return out.sort(([, a], [, b]) => a[0] - b[0]);
}

// swapsIn groups the changes of the notes of a batch. Each swap has a key, a label, and its places,
// which are a note and the indexes of the edits made there. The most places come first.
function swapsIn(items) {
  const swaps = new Map();
  for (const item of items) {
    if (!item.plan || (item.state !== READY && item.state !== WAITING)) continue;
    for (const [says, edits] of placesIn(item.plan)) {
      const key = (says.name || `${says.was}\n${says.now}`).toLowerCase();
      if (!swaps.has(key)) swaps.set(key, { key, label: says, places: [] });
      const { places, ...entry } = swaps.get(key);
      // The word as it stands inside a sentence is the better name.
      if (says.was && says.was === says.was.toLowerCase()) swaps.set(key, { ...entry, label: says, places });
      // Two spots behind one change are one place, since they can only go together.
      const last = places.at(-1);
      if (last && last.item === item && edits.some((i) => last.edits.includes(i))) {
        last.edits = [...new Set([...last.edits, ...edits])];
      } else places.push({ item, edits });
    }
  }
  return [...swaps.values()].sort((a, b) => b.places.length - a.places.length);
}

// describe returns the change at a place with a few words of the note on both sides.
function describe({ item, edits }) {
  const { text, edits: all } = item.plan;
  const parts = edits.map((i) => all[i]);
  const start = parts[0].start;
  const end = parts.at(-1).end;
  const changes = parts.map((e) => ({ from: e.start - start, to: e.end - start, insert: e.text }));
  return new Chop(text, [{ start, end, text: applyChanges(text.slice(start, end), changes) }]).describe()[0];
}

module.exports = { describe, swapsIn };
