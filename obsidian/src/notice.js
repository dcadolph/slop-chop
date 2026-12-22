/* Notices with buttons under the message. */
"use strict";

const { Notice } = require("obsidian");

// NOTICE_MS is how long a notice with buttons stays.
const NOTICE_MS = 10000;

// showNotice shows a message with a button for each entry of buttons, a map of label to what it
// does, and returns the buttons by label.
function showNotice(message, buttons) {
  const body = document.createDocumentFragment();
  body.append(message);
  const row = document.createElement("div");
  row.className = "slop-chop-notice-buttons";
  const made = {};
  for (const [label, run] of Object.entries(buttons)) {
    const el = document.createElement("button");
    el.textContent = label;
    el.addEventListener("click", run);
    row.append(el);
    made[label] = el;
  }
  body.append(row);
  new Notice(body, NOTICE_MS);
  return made;
}

module.exports = { NOTICE_MS, showNotice };
