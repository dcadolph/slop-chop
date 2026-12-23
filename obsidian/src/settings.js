/* The saved settings and how they turn into what the engine takes. */
"use strict";

// DEFAULT_SETTINGS is the plugin's saved state before the user changes anything.
const DEFAULT_SETTINGS = {
  preset: "cleaver",
  dialect: "",
  voiceKeep: "",
  voicePrefer: "",
  voiceAvoid: "",
  underline: true,
  statusBar: true,
  alwaysReview: false,
  showChop: true,
  offerPaste: true,
  excluded: [],
  welcomed: false,
  ignored: {},
};

// parseWords reads one word or phrase per line. A line meant for the Prefer list is a problem
// rather than a word nobody will ever write.
function parseWords(text) {
  const words = [];
  const problems = [];
  eachLine(text, (line, n) => {
    if (line.includes("=>")) problems.push(`Line ${n} has an arrow, which belongs in Prefer.`);
    else words.push(line);
  });
  return { value: words, problems };
}

// parsePairs reads one "from => to" per line into a map. An empty to cuts the word.
function parsePairs(text) {
  const pairs = {};
  const problems = [];
  eachLine(text, (line, n) => {
    const [from, to = "", ...extra] = line.split("=>").map((s) => s.trim());
    if (!from) problems.push(`Line ${n} has nothing before the arrow.`);
    else if (extra.length > 0) problems.push(`Line ${n} has more than one arrow.`);
    else pairs[from] = to;
  });
  return { value: pairs, problems };
}

// eachLine calls visit with each line that is not blank and its number.
function eachLine(text, visit) {
  (text || "").split("\n").forEach((line, i) => {
    if (line.trim()) visit(line.trim(), i + 1);
  });
}

// engineSettings returns the saved choices in the shape the engine takes. The engine folds the
// voice over the preset the way the command line folds a voice file.
function engineSettings(settings) {
  return {
    presets: settings.preset ? [settings.preset] : [],
    dialect: settings.dialect,
    voice: {
      keep: parseWords(settings.voiceKeep).value,
      prefer: parsePairs(settings.voicePrefer).value,
      avoid: parseWords(settings.voiceAvoid).value,
    },
  };
}

module.exports = { DEFAULT_SETTINGS, engineSettings, parsePairs, parseWords };
