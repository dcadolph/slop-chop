/* A chop of many notes: plan them all, make the changes that stay ticked, and take them back. It
   changes nothing until make is called, and never writes over a note that has moved on. */
"use strict";

const { BACKGROUND } = require("./engine");
const { Note } = require("./note");

// The states of a note in a batch. READY has changes to make and CLEAN has none. MOVED was edited by
// someone since it was planned or chopped, so it was left as it is.
const WAITING = "waiting";
const READY = "ready";
const CLEAN = "clean";
const CHOPPED = "chopped";
const UNDONE = "undone";
const MOVED = "moved";
const FAILED = "failed";

// OPTIONS has the open note's own checks go ahead of the batch.
const OPTIONS = { priority: BACKGROUND };

// Batch holds the notes of one chop, in the order they were given.
class Batch {
  // constructor takes the app, what chops a note, and the files.
  constructor(app, chopper, files) {
    this.chopper = chopper;
    this.items = files.map((file) => ({
      file,
      note: new Note(app, { file }),
      state: WAITING,
      plan: null,
      ticked: [],
      made: null,
      problem: null,
    }));
    this.busy = false;
    this.stopping = false;
  }

  // in returns the notes in a state.
  in(state) {
    return this.items.filter((item) => item.state === state);
  }

  // cancel stops after the note at hand. What is done stays done.
  cancel() {
    this.stopping = true;
  }

  // plan works out the changes of every note that waits for it.
  plan(step) {
    return this.each(this.in(WAITING), step, (item) => this.replan(item));
  }

  // replan works out the changes of one note as it reads now.
  async replan(item) {
    item.plan = await this.chopper.plan(item.note, await item.note.read(), null, OPTIONS);
    item.ticked = item.plan.edits.map(() => true);
    item.state = item.plan.edits.length > 0 ? READY : CLEAN;
  }

  // make makes the ticked changes of every note that is ready. A note with none ticked is left out.
  make(step) {
    const chosen = this.in(READY).filter((item) => item.ticked.some(Boolean));
    return this.each(chosen, step, async (item) => {
      item.made = await this.chopper.make(item.note, item.plan, item.ticked, OPTIONS);
      item.state = item.made ? CHOPPED : MOVED;
    });
  }

  // undo takes the chop out of the given notes, all of them unless told. A note edited since then
  // keeps those edits, so its chop stays.
  undo(step, items = this.in(CHOPPED)) {
    return this.each(items, step, async (item) => {
      const { chop } = item.made;
      // Undo in the editor may have been there first.
      const undone = (await item.note.read()) === chop.before || (await this.chopper.putBack(item.note, chop, []));
      item.state = undone ? UNDONE : MOVED;
    });
  }

  // each runs work on the notes one at a time and calls step after each with how many are done. A note
  // that fails keeps its reason and the rest go on. It reports whether it got through them all.
  async each(items, step = () => {}, work) {
    if (this.busy) throw new Error("this batch is already at work");
    this.busy = true;
    this.stopping = false;
    try {
      for (const [i, item] of items.entries()) {
        if (this.stopping) return false;
        try {
          await work(item);
        } catch (err) {
          item.state = FAILED;
          item.problem = (err && err.message) || String(err);
        }
        step(i + 1, items.length, item);
      }
      return true;
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { Batch, CHOPPED, CLEAN, FAILED, MOVED, READY, UNDONE, WAITING };
