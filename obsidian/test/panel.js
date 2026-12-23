/* What the tests of the panel share: a loaded plugin with a note in front, and ways to read and work
   the list. */
"use strict";

const assert = require("node:assert");
const path = require("node:path");
const { obsidian, notices, shown, MarkdownView, ThreadWorker } = require("./stubs");
const { EditorState } = require("@codemirror/state");
const { EditorView } = require("@codemirror/view");
const { history } = require("@codemirror/commands");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const LONG = "The cat sat on the mat and looked out at the rain for a good long time before it went to sleep by the fire in the next room. ";

// until waits for fn to return something, and returns it.
async function until(fn, what) {
  for (let i = 0; i < 500; i++) {
    const got = fn();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`gave up waiting for ${what}`);
}

// open loads the plugin with a note in front and the panel beside it.
async function open(t, text, { saved = null, WorkerClass = ThreadWorker, mode = "source" } = {}) {
  globalThis.Worker = WorkerClass;
  notices.length = shown.length = 0;
  const plugin = new SlopChop({ welcomed: true, ...saved });
  const { app } = plugin;
  await plugin.onload();
  const views = [];
  t.after(async () => {
    for (const leaf of app.side) await leaf.view.onClose();
    views.forEach((v) => v.destroy());
    plugin.onunload();
  });
  // note puts a note in front in a real editor.
  const note = (doc, name = "note.md") => {
    const file = { path: name };
    app.files[name] = doc;
    const owner = { file };
    const info = obsidian.editorInfoField.init(() => owner);
    const state = EditorState.create({ doc, extensions: [info, history(), plugin.extension] });
    const cm = new EditorView({ state, parent: document.body });
    views.push(cm);
    owner.editor = { cm, getValue: () => cm.state.doc.toString() };
    app.show(new MarkdownView(file, owner.editor, mode));
    app.trigger("file-open", file);
    return cm;
  };
  const cm = text === null ? null : note(text);
  await plugin.ribbon();
  const root = app.revealed.view.contentEl;
  return { plugin, app, cm, note, root };
}

// rows returns the text of the rows of the panel.
const rows = (root) => root.all(".slop-chop-rows .slop-chop-row").map((el) => el.textContent);

// listed waits for the panel to list a number of rows, and returns them.
const listed = (root, n) => until(() => rows(root).length === n && rows(root), `${n} rows, not ${rows(root).join(" | ")}`);

// button finds a button of the panel by the start of its label.
const button = (root, label) => root.all("button").find((b) => b.textContent.startsWith(label));

// key presses a key where the keyboard is.
function key(name) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  return new Promise((r) => setTimeout(r, 0));
}

module.exports = { LONG, button, key, listed, open, rows, until };
