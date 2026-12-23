/* How a score reads: its band in words, the habits behind it, and when a note is too short to have
   one. */
"use strict";

const { isTell, plural } = require("./chop");

// SHORT is how many words a note needs before its score means anything.
const SHORT = 25;

// BANDS are the engine's bands in words.
const BANDS = { low: "Reads clean", mid: "Mixed", high: "Dense with tells" };

// CLEAN is the score below which a note reads clean, and its habits are not worth a mention.
const CLEAN = 25;

// NOTABLE is how many points a habit adds before it is named.
const NOTABLE = 3;

// HABITS are the parts of the engine's score that belong to a whole note, in words.
const HABITS = {
  hedging: "Lots of hedging, with words like may, could and likely.",
  weighing: "Often weighs both sides, with phrases like on the other hand.",
  drumbeat: "Many sentences snap shut on a short line, like that's the point.",
  tails: "Many sentences end with a comma and an \u2011ing phrase.",
  clauses: "Nearly every sentence has a comma.",
  cadence: "Most sentences run about the same length.",
};

// badPart returns the worst part of a note that reads clean but for that part, or null. Both bands are
// the engine's.
function badPart({ worst }, band) {
  return band === "low" && worst && worst.band === "high" ? worst : null;
}

// partWords says how a bad part scores.
function partWords(value) {
  return `One part scores ${value}`;
}

// isShort reports whether a note has too few words for a score.
function isShort(words) {
  return words < SHORT;
}

// habitsIn returns the habits that hold a score up, in words, the largest first. A note that is
// short or reads clean has none worth naming.
function habitsIn(score) {
  if (isShort(score.words) || score.value < CLEAN) return [];
  return Object.keys(HABITS)
    .filter((name) => score[name] >= NOTABLE)
    .sort((a, b) => score[b] - score[a])
    .map((name) => HABITS[name]);
}

// summarize returns the numbers of a note that is ready: its band in words, whether it is too short
// to score, how many tells it has, as a number and in words, how many findings are ignored, its habits,
// and the one bad part of a note that is clean but for it.
function summarize({ tells, score, band }) {
  const ignored = tells.filter((t) => t.finding.ignored).length;
  const count = tells.filter((t) => isTell(t.finding) && !t.finding.ignored).length;
  const habits = habitsIn(score);
  const part = badPart(score, band);
  const words = part ? "Mostly clean" : band === "high" && count === 0 && habits.length > 0 ? "Dense with habits" : BANDS[band];
  return { band: words, short: isShort(score.words), count, tells: plural(count, "tell"), ignored, habits, part };
}

module.exports = { BANDS, CLEAN, badPart, habitsIn, isShort, partWords, summarize };
