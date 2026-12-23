/* What the last vault chop changed, with a way back for all of it, for a note, and for one change. */
"use strict";

const { Notice } = require("obsidian");
const { addChange } = require("./changes-modal");
const { plural } = require("./chop");
const { AROUND, CHOPPED, EDITED, GONE, UNDONE } = require("./last-chop");
const { NotesWindow, nameOf } = require("./notes-window");

// nearby returns a change with the words around it on its own line, and none of them cut in half. The
// store keeps a fixed number of characters on each side.
function nearby(change) {
  const left = change.left.slice(change.left.lastIndexOf("\n") + 1);
  const [right] = change.right.split(/\r?\n/, 1);
  return {
    ...change,
    left: left.length < AROUND ? left : `…${left.replace(/^\S*\s/, "")}`,
    right: right.length < AROUND ? right : `${right.replace(/\s\S*$/, "")}…`,
  };
}

// VaultChanges lists the notes of the last vault chop. look resolves with how a note stands, putBack puts
// one change of a note back, and undo puts whole notes back and says what became of them.
class VaultChanges extends NotesWindow {
  constructor(app, paths, { look, putBack, undo, closed }) {
    super(app, paths.map((path) => ({ path, state: null, changes: [] })));
    Object.assign(this, { look, putBack, undo, closed });
    this.busy = false;
  }

  // onOpen builds the window and looks at each note as it reads now.
  async onOpen() {
    this.build("What the vault chop changed");
    const go = this.foot.createDiv({ cls: "slop-chop-go" });
    this.all = go.createEl("button", { text: "Undo all", attr: { type: "button" } });
    this.all.addEventListener("click", () => this.work(() => this.takeBack(this.notes)));
    this.show(this.notes[0]);
    await this.work(async () => {
      for (const note of this.notes) {
        await this.read(note);
        if (this.gone) return;
        if (note === this.at) this.refill();
        else this.draw();
      }
    });
    if (!this.gone) this.rows[0].stop.focus();
  }

  // read works out how a note stands. A change that was put back here stays in the list.
  async read(note) {
    const { state, changes } = await this.look(note.path).catch(() => ({ state: GONE, changes: [] }));
    const left = note.changes.filter((c) => !c.isBack);
    if (left.length !== changes.length) note.changes = changes;
    else left.forEach((change, i) => Object.assign(change, changes[i]));
    // With its last change back, there is nothing more to know of a note.
    note.state = note.changes.length > 0 && note.changes.every((c) => c.isBack) ? UNDONE : state;
  }

  // work runs one step with every button off.
  async work(step) {
    if (this.busy) return;
    this.busy = true;
    this.draw();
    try {
      await step();
    } catch (err) {
      new Notice("Could not put it back: " + ((err && err.message) || err));
    } finally {
      this.busy = false;
      if (!this.gone) this.refill();
    }
  }

  // takeBack puts whole notes back and says what became of them.
  async takeBack(notes) {
    const out = await this.undo(notes.map((n) => n.path));
    for (const note of notes) {
      if (out.back.includes(note.path)) {
        note.state = UNDONE;
        for (const change of note.changes) change.isBack = true;
      } else if (note.state !== UNDONE) await this.read(note);
    }
    if (!this.gone) this.status.setText(out.message);
  }

  // takeOne puts one change back. The store counts the changes that are left.
  async takeOne(note, change) {
    const index = note.changes.filter((c) => !c.isBack).indexOf(change);
    if (await this.putBack(note.path, index)) change.isBack = true;
    else this.status.setText("The words around that change are not there any more, so it was left as it is.");
    await this.read(note);
  }

  // fill lists the changes of a note.
  fill(note) {
    const { pane } = this;
    const { path, state, changes } = note;
    const head = this.head(path, "Open note", () => this.openNote(path));
    if (state === null) {
      pane.createEl("p", { cls: "slop-chop-status", text: "Reading…" });
      return;
    }
    const undo = head.createEl("button", { text: "Undo this note", attr: { type: "button" } });
    undo.disabled = this.busy || state !== CHOPPED;
    undo.addEventListener("click", () => this.work(() => this.takeBack([note])));
    if (state === EDITED) {
      const about = "This note was edited since the chop, so it cannot go back whole. Each change can, where its words still stand.";
      pane.createEl("p", { cls: "slop-chop-status", text: about });
    }
    if (state === GONE) pane.createEl("p", { cls: "slop-chop-status", text: "This note is no longer there, or cannot be read." });
    const list = pane.createEl("ul");
    for (const change of changes) {
      const row = list.createEl("li", { cls: `slop-chop-change${change.isBack ? " is-put-back" : ""}` });
      addChange(row, nearby(change));
      if (!change.isBack && !change.standing) {
        row.createSpan({ cls: "slop-chop-change-about", text: "The words around it changed." });
        continue;
      }
      const button = row.createEl("button", { text: change.isBack ? "Put back ✓" : "Put back", attr: { type: "button" } });
      button.disabled = this.busy || change.isBack;
      button.addEventListener("click", () => this.work(() => this.takeOne(note, change)));
    }
  }

  // row returns what the row of a note says.
  row({ path, state, changes }) {
    // A run that was broken off never got to some of its notes.
    const says = { [UNDONE]: changes.some((c) => c.isBack) ? "Put back" : "As it was", [GONE]: "No longer there", [EDITED]: "Edited since" };
    const left = changes.filter((c) => !c.isBack).length;
    return { name: nameOf(path), detail: state === null ? "" : says[state] || plural(left, "change"), isOut: state === UNDONE || state === GONE };
  }

  // draw also sets the button that puts everything back.
  draw() {
    super.draw();
    this.all.disabled = this.busy || !this.notes.some((n) => n.state === CHOPPED);
  }

  // openNote closes the window, which would lie over the note, and opens it.
  openNote(path) {
    const file = this.app.vault.getMarkdownFiles().find((f) => f.path === path);
    if (!file) return;
    this.close();
    this.app.workspace.getLeaf("tab").openFile(file);
  }
}

module.exports = { VaultChanges };
