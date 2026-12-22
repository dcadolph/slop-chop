/* How a score reads: its band in words, and when a note is too short to have one. */
"use strict";

const { isTell, plural } = require("./chop");

// SHORT is how many words a note needs before its score means anything.
const SHORT = 25;

// BANDS are the engine's bands in words.
const BANDS = { low: "Reads clean", mid: "Mixed", high: "Dense with tells" };

// summarize returns the numbers of a note that is ready: its band in words, whether it is too short
// to score, and how many tells it has, as a number and in words.
function summarize({ tells, score, band }) {
  const count = tells.filter((t) => isTell(t.finding)).length;
  return { band: BANDS[band], short: score.words < SHORT, count, tells: plural(count, "tell") };
}

module.exports = { summarize };
