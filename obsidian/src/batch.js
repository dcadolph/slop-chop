/* A chop of many notes: plan them all, then make the changes that stay ticked. It changes nothing until
   make is called, and never writes over a note that has moved on. */
"use strict";

const { Chop, carryTicks } = require("./chop");
const { BACKGROUND } = require("./engine");
const { Note } = require("./note");

// The states of a note in a batch. READY has changes to make and CLEAN has none. OFF was turned off or
// excluded since it was picked. MOVED was edited by someone since it was planned, so it was left alone.
const WAITING = "waiting";
const READY = "ready";
const CLEAN = "clean";
const OFF = "off";
const CHOPPED = "chopped";
const MOVED = "moved";
const FAILED = "failed";

// OPTIONS has the open note's own checks go ahead of the batch.
const OPTIONS = { priority: BACKGROUND };

// GIVE_UP is how many notes in a row may fail before the work stops.
const GIVE_UP = 3;

// Batch holds the notes of one chop, in the order they were given.
class Batch {
  // constructor takes the app, what chops a note, the files, and what reports whether a file is off.
  constructor(app, chopper, files, isOff = () => false) {
    Object.assign(this, { chopper, isOff });
    this.items = files.map((file) => ({
      file,
      note: new Note(app, { file }),
      state: WAITING,
      plan: null,
      ticked: [],
      made: null,
      problem: null,
    }));
    this.next = null;
    this.now = null;
    this.busy = false;
    this.stopping = false;
    this.problem = null;
  }

  // in returns the notes in a state.
  in(state) {
    return this.items.filter((item) => item.state === state);
  }

  // chosen returns the notes with a change to make.
  chosen() {
    return this.in(READY).filter((item) => item.ticked.some(Boolean));
  }

  // chops returns what make is about to do, as a map of path to Chop.
  chops() {
    return new Map(this.chosen().map(({ file, plan, ticked }) => [file.path, new Chop(plan.text, plan.edits.filter((_, i) => ticked[i]))]));
  }

  // cancel stops after the note at hand. What is done stays done.
  cancel() {
    this.stopping = true;
  }

  // prefer has a note planned before the others that wait.
  prefer(item) {
    this.next = item;
  }

  // plan works out the changes of every note that waits for it, also of one that starts to wait while
  // this runs.
  plan(step) {
    const pick = () => (this.next && this.next.state === WAITING ? this.next : this.items.find((item) => item.state === WAITING));
    return this.each(pick, step, (item) => this.replan(item));
  }

  // replan works out the changes of one note as it reads now. Choices that still match stay.
  async replan(item) {
    item.problem = null;
    if (this.isOff(item.file)) {
      item.state = OFF;
      return;
    }
    // A change from here on has the note wait again.
    item.state = READY;
    const text = await item.note.read();
    const old = item.plan;
    if (!old || old.text !== text) {
      const plan = await this.chopper.plan(item.note, text, null, OPTIONS);
      item.ticked = old ? carryTicks(old, item.ticked, plan) : plan.edits.map(() => true);
      item.plan = plan;
    }
    if (item.state === READY && item.plan.edits.length === 0) item.state = CLEAN;
  }

  // moved has a note planned again, and reports whether it is one of these.
  moved(file) {
    const item = this.items.find((i) => i.file.path === file.path);
    if (!item || item.state === OFF) return false;
    item.state = WAITING;
    return true;
  }

  // make makes the ticked changes of every note that is ready. A note with none ticked is left out.
  // before hears the editor, or null, and the changes, as in Chopper.make.
  make(step, before) {
    const rest = this.chosen();
    return this.each(() => rest.shift(), step, async (item) => {
      item.made = await this.chopper.make(item.note, item.plan, item.ticked, { ...OPTIONS, before });
      item.state = item.made ? CHOPPED : MOVED;
    });
  }

  // each runs work on one note after another, as pick gives them, and calls step before and after each. A
  // note that fails keeps its reason and the rest go on, up to a few in a row. It reports whether it got
  // through them all.
  async each(pick, step = () => {}, work) {
    if (this.busy) throw new Error("this batch is already at work");
    this.busy = true;
    this.stopping = false;
    this.problem = null;
    let failures = 0;
    try {
      for (let item = pick(); item; item = pick()) {
        this.now = item;
        step(item, false);
        try {
          await work(item);
          failures = 0;
        } catch (err) {
          item.state = FAILED;
          item.problem = (err && err.message) || String(err);
          failures++;
        }
        this.now = null;
        step(item, true);
        if (failures === GIVE_UP) this.problem = item.problem;
        if (this.stopping || this.problem) return !pick();
      }
      return true;
    } finally {
      this.now = null;
      this.busy = false;
    }
  }
}

module.exports = { Batch, CHOPPED, CLEAN, FAILED, MOVED, OFF, READY, WAITING };
