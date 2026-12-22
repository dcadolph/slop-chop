/* The box on the settings page to try the settings in. */
"use strict";

const { EditorState } = require("@codemirror/state");
const { EditorView } = require("@codemirror/view");

// SAMPLE has a swap, a cut, and a tell only the writer can fix.
const SAMPLE = "In summary, we delve into a robust plan. It's not just a tool, it's a movement.";

// addSample puts the box in a page element and returns the function that takes it down.
function addSample(parent, extensions) {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: SAMPLE,
      extensions: [extensions, EditorView.lineWrapping, EditorView.contentAttributes.of({ "aria-label": "Try it" })],
    }),
  });
  return () => view.destroy();
}

module.exports = { SAMPLE, addSample };
