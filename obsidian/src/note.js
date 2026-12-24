/* Reading and changing a note wherever it is: in an editor, in reading view, or closed. */
"use strict";

const { MarkdownView } = require("obsidian");
const { applyChanges } = require("./chop");

// USER_EVENT names our edits in the editor's history, which keeps one from joining the typing
// just before it into a single undo step.
const USER_EVENT = "slop-chop";

// BOM is the mark some editors put at the start of a file. Obsidian leaves it out of what it reads, and
// hands it over when a file is changed.
const BOM = "\uFEFF";

// editing reports whether an editor's owner is showing the editor and not the reading view.
function editing(owner) {
  if (!owner || !owner.editor) return false;
  if (typeof owner.getMode === "function" && owner.getMode() !== "source") return false;
  const { cm } = owner.editor;
  return !cm || !cm.dom || cm.dom.isConnected;
}

// change applies changes to an editor in one step. Going to CodeMirror itself leaves the cursor,
// the folds, and the scroll where they are, since Obsidian's own transaction scrolls to the
// cursor. effects go in the same step.
function change(editor, changes, effects = []) {
  if (editor.cm) {
    editor.cm.dispatch({ changes, effects, userEvent: USER_EVENT });
    return;
  }
  const at = (offset) => editor.offsetToPos(offset);
  editor.transaction(
    { changes: changes.map((c) => ({ from: at(c.from), to: at(c.to), text: c.insert })) },
    USER_EVENT,
  );
}

// noteInFront returns the note the app's main area shows, or null. A sidebar in use does not count.
function noteInFront(app) {
  const leaf = app.workspace.getMostRecentLeaf();
  const view = leaf && leaf.view;
  return view instanceof MarkdownView && view.file ? view : null;
}

// Note is one note. owner is the view, or anything else with an editor and a file.
class Note {
  constructor(app, owner) {
    this.app = app;
    this.owner = owner;
    this.file = owner.file;
  }

  // is reports whether file is this note.
  is(file) {
    return Boolean(file && this.file && file.path === this.file.path);
  }

  // views returns the open Markdown views of the note.
  views() {
    return this.app.workspace
      .getLeavesOfType("markdown")
      .map((leaf) => leaf.view)
      .filter((view) => view instanceof MarkdownView && this.is(view.file));
  }

  // editors returns every editor showing the note, the owner's first.
  editors() {
    const own = this.owner.file === this.file ? [this.owner] : [];
    return [...new Set([...own, ...this.views()])].filter(editing).map((owner) => owner.editor);
  }

  // read returns the note's text as it is now.
  async read() {
    const [editor] = editing(this.owner) ? [this.owner.editor] : this.editors();
    if (editor) return editor.getValue();
    await this.save();
    return this.app.vault.read(this.file);
  }

  // save writes out what a view in reading mode has not saved yet.
  async save() {
    for (const view of this.views()) await view.save();
  }

  // apply makes the changes if the note still reads as expected, and reports whether it did. before
  // hears the editor, or null, just ahead of the change and returns the effects to go with it.
  async apply(expected, changes, before = () => []) {
    const editors = this.editors();
    if (editors.length > 0) {
      const editor = editors.find((e) => e.getValue() === expected);
      if (!editor) return false;
      change(editor, changes, before(editor));
      return true;
    }
    if (!this.file) return false;
    await this.save();
    let applied = false;
    await this.app.vault.process(this.file, (held) => {
      const mark = held.startsWith(BOM) && !expected.startsWith(BOM) ? BOM : "";
      const text = held.slice(mark.length);
      applied = text === expected;
      if (applied) before(null);
      return applied ? mark + applyChanges(text, changes) : held;
    });
    return applied;
  }
}

module.exports = { Note, USER_EVENT, editing, noteInFront };
