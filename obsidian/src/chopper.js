/* Chopping a note: ask the engine, apply the edits, and say what happened with a way back. */
"use strict";

const { Notice } = require("obsidian");
const { Chop, isTell, needYou, summary, touches, within } = require("./chop");
const { ChangesModal } = require("./changes-modal");
const { Note } = require("./note");

// NOTICE_MS is how long the notice of a chop stays.
const NOTICE_MS = 10000;

// WAIT_MS is how long a chop may take before a notice says it is running.
const WAIT_MS = 500;

// inside returns the findings that touch one of the ranges.
function inside(findings, ranges) {
  return findings.filter((f) => ranges.some((r) => f.start < r.to && f.end > r.from));
}

// Chopper runs chops for the plugin.
class Chopper {
  // constructor takes the app, the engine client, a function that returns the engine settings in
  // force, and the ignored tells.
  constructor(app, engine, settings, ignores) {
    this.app = app;
    this.engine = engine;
    this.settings = settings;
    this.ignores = ignores;
    this.running = false;
    this.offers = new Set();
  }

  // chop chops the note an owner shows. With ranges it changes nothing outside them, though it
  // reads the whole note, so a selection inside code or a heading is known for what it is.
  async chop(owner, ranges = null) {
    if (this.running) return;
    this.running = true;
    let waiting = null;
    const timer = setTimeout(() => (waiting = new Notice("Chopping…", 0)), WAIT_MS);
    try {
      await this.run(new Note(this.app, owner), ranges);
    } catch (err) {
      new Notice("Could not chop: " + ((err && err.message) || err));
    } finally {
      clearTimeout(timer);
      if (waiting) waiting.hide();
      this.running = false;
    }
  }

  // run does the work of chop.
  async run(note, ranges) {
    const text = await note.read();
    const settings = this.settings();
    const found = await this.engine.check(text, settings, { fix: true });
    const path = note.file && note.file.path;
    const { shown, ignored } = this.ignores.split(path, text, found.findings);
    const all = found.edits || [];
    const edits = all.filter((e) => (!ranges || within(ranges, e)) && !ignored.some((f) => touches(e, f)));
    if (edits.length === 0) {
      const scope = ranges ? inside(shown, ranges) : shown;
      const left = needYou(scope.filter(isTell).length);
      new Notice(left ? `Nothing to fix by itself. ${left}` : "Nothing to chop.");
      return;
    }
    const chop = new Chop(text, edits);
    // A partial chop leaves a text the engine has not read yet.
    const after = edits.length === all.length ? found.after : await this.engine.check(chop.text(), settings);
    if (!(await note.apply(text, chop.changes()))) {
      new Notice("The note changed during the chop, so nothing was applied. Try again.");
      return;
    }
    const left = this.ignores.split(path, chop.text(), after.findings).shown;
    const remaining = ranges ? inside(left, ranges.map((r) => chop.after(r))) : left;
    this.offer(note, chop, summary({
      fixed: chop.fixed(shown),
      changed: edits.length,
      left: remaining.filter(isTell).length,
      before: found.score.value,
      after: after.score.value,
    }));
  }

  // offer shows the notice of a chop. Its Undo works only while the note reads as the chop left
  // it, so the button goes when the note changes.
  offer(note, chop, message) {
    const body = document.createDocumentFragment();
    body.append(message);
    const row = document.createElement("div");
    row.className = "slop-chop-notice-buttons";
    const button = (label, run) => {
      const el = document.createElement("button");
      el.textContent = label;
      el.addEventListener("click", run);
      row.append(el);
      return el;
    };
    const putBack = (...indexes) => this.putBack(note, chop, indexes);
    button("Show changes", () => new ChangesModal(this.app, chop, putBack).open());
    const undo = button("Undo", async () => {
      if (!(await putBack())) new Notice("The note has changed since the chop, so it was left as it is.");
    });
    body.append(row);
    new Notice(body, NOTICE_MS);
    const offer = { note, chop, withdraw: () => undo.remove() };
    this.offers.add(offer);
    offer.timer = setTimeout(() => this.offers.delete(offer), NOTICE_MS * 2);
  }

  // putBack takes edits out of the note again, all of them when no index is given, and reports
  // whether the note still read as the chop left it.
  async putBack(note, chop, indexes) {
    const text = chop.text();
    const reversal = chop.reversal(...indexes);
    const standing = chop.standing;
    // The editor reports the change while it is applied, so the chop has to match it by then.
    chop.putBack(...indexes);
    const applied = reversal.length > 0 && (await note.apply(text, reversal));
    if (!applied) chop.standing = standing;
    return applied;
  }

  // changed withdraws Undo from the notice of any chop the note has moved on from.
  changed(file, text) {
    for (const offer of this.offers) {
      if (!offer.note.is(file) || offer.chop.text() === text) continue;
      offer.withdraw();
      this.offers.delete(offer);
    }
  }

  // close forgets every chop, for a plugin that is shutting down.
  close() {
    for (const offer of this.offers) clearTimeout(offer.timer);
    this.offers.clear();
  }

  // watching reports whether any notice could still undo a chop of file.
  watching(file) {
    return [...this.offers].some((offer) => offer.note.is(file));
  }
}

module.exports = { Chopper };
