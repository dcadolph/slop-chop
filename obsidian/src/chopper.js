/* Chopping a note: ask the engine, apply the edits, and say what happened with a way back. */
"use strict";

const { Notice } = require("obsidian");
const { Chop, isTell, mover, needYou, summary, touches, within } = require("./chop");
const { ChangesModal } = require("./changes-modal");
const { Note } = require("./note");
const { NOTICE_MS, showNotice } = require("./notice");
const { ReviewModal } = require("./review-modal");
const { habitsIn } = require("./score");

// WAIT_MS is how long a chop may take before a notice says it is running.
const WAIT_MS = 500;

// inside returns the findings that touch one of the ranges.
function inside(findings, ranges) {
  return findings.filter((f) => ranges.some((r) => f.start < r.to && f.end > r.from));
}

// Chopper runs chops for the plugin.
class Chopper {
  // constructor takes the app, the engine client, a function that resolves with the engine settings
  // for a file, the ignored tells, and what opens the panel.
  constructor(app, engine, settings, ignores, openPanel) {
    this.app = app;
    this.engine = engine;
    this.settings = settings;
    this.ignores = ignores;
    this.openPanel = openPanel;
    this.running = false;
    this.offers = new Set();
    this.reviewing = null;
  }

  // chop chops the note an owner shows. With ranges it changes nothing outside them, though it
  // reads the whole note, so a selection inside code or a heading is known for what it is. With
  // review it lists the changes first and makes the ones that stay ticked.
  async chop(owner, ranges = null, review = false) {
    if (this.running) return;
    this.running = true;
    let waiting = null;
    const timer = setTimeout(() => (waiting = new Notice(review ? "Checking…" : "Chopping…", 0)), WAIT_MS);
    try {
      const note = new Note(this.app, owner);
      const plan = await this.plan(note, await note.read(), ranges);
      if (plan.edits.length === 0) this.nothing(plan);
      else if (review) this.review(note, plan);
      else if (!(await this.apply(note, plan))) {
        new Notice("The note changed during the chop, so nothing was applied. Try again.");
      }
    } catch (err) {
      new Notice("Could not chop: " + ((err && err.message) || err));
    } finally {
      clearTimeout(timer);
      if (waiting) waiting.hide();
      this.running = false;
    }
  }

  // plan works out what a chop of text would change. edits are the changes to make, and whole says
  // whether the engine has read the text they leave, with nothing in it ignored. options go to the
  // engine with the call.
  async plan(note, text, ranges = null, options = {}) {
    const settings = await this.settings(note.file);
    const path = note.file && note.file.path;
    const found = await this.engine.check(text, settings, {
      ...options,
      fix: true,
      ignored: this.ignores.locate(path, text),
    });
    const { shown, ignored } = this.ignores.split(path, text, found.findings);
    const all = found.edits || [];
    const edits = all.filter((e) => (!ranges || within(ranges, e)) && !ignored.some((f) => touches(e, f)));
    return { text, ranges, settings, found, shown, edits, whole: edits.length === all.length && ignored.length === 0 };
  }

  // nothing says that a chop has nothing to change, and how many tells need the writer.
  nothing({ found, ranges, shown }) {
    const scope = ranges ? inside(shown, ranges) : shown;
    const left = needYou(scope.filter(isTell).length);
    const show = { Show: () => this.openPanel() };
    if (left) showNotice(`Nothing to fix by itself. ${left}`, show);
    else if (!ranges && habitsIn(found.score).length > 0) {
      showNotice("Nothing to chop. The score comes from habits across the note.", show);
    }
    else new Notice("Nothing to chop.");
  }

  // review opens the window that lists the changes of a plan.
  review(note, plan) {
    const modal = new ReviewModal(this.app, plan, {
      apply: (now, ticked) => this.apply(note, now, ticked),
      replan: async (old) => {
        const text = await note.read();
        if (text === old.text) return old;
        return this.plan(note, text, old.ranges && old.ranges.map(mover(old.text, text)));
      },
      closed: () => (this.reviewing = null),
    });
    this.reviewing = { note, modal };
    modal.open();
  }

  // moved hears that a note may have changed, for a review of it that is open.
  moved(file) {
    if (this.reviewing && this.reviewing.note.is(file)) this.reviewing.modal.refresh();
  }

  // apply makes the ticked changes of a plan and shows the notice. It reports whether the note still
  // read as planned.
  async apply(note, plan, ticked) {
    const made = await this.make(note, plan, ticked);
    if (made) this.offer(note, made.chop, summary(made));
    return Boolean(made);
  }

  // make makes the ticked changes of a plan, all of them unless told, and returns the chop with its
  // counts and both scores. It returns null, with nothing changed, when the note no longer reads as
  // planned.
  async make(note, plan, ticked = plan.edits.map(() => true), options = {}) {
    const { edits, found, ranges, shown, text } = plan;
    const chosen = edits.filter((_, i) => ticked[i]);
    const declined = edits.filter((_, i) => !ticked[i]);
    const chop = new Chop(text, chosen);
    const ignored = this.ignores.moved(note.file && note.file.path, text, chop.changes());
    // A partial chop leaves a text the engine has not read yet.
    const after =
      plan.whole && declined.length === 0
        ? found.after
        : await this.engine.check(chop.text(), plan.settings, { ...options, ignored });
    if (!(await note.apply(text, chop.changes()))) return null;
    if (ignored.length > 0) this.ignores.add(note.file.path, chop.text(), ignored);
    const left = after.findings.filter((f) => !ignored.some((t) => t.rule === f.rule && t.start === f.start && t.end === f.end));
    const remaining = ranges ? inside(left, ranges.map((r) => chop.after(r))) : left;
    // A change someone turned down needs nothing more from them.
    const settled = declined.map((e) => {
      const { from, to } = chop.after({ from: e.start, to: e.end });
      return { start: from, end: to };
    });
    return {
      chop,
      fixed: chop.fixed(shown),
      changed: chosen.length,
      left: remaining.filter((f) => isTell(f) && !settled.some((e) => touches(e, f))).length,
      before: found.score.value,
      after: after.score.value,
    };
  }

  // offer shows the notice of a chop. Its Undo works only while the note reads as the chop left
  // it, so the button goes when the note changes.
  offer(note, chop, message) {
    const putBack = (...indexes) => this.putBack(note, chop, indexes);
    const buttons = showNotice(message, {
      "Show changes": () => new ChangesModal(this.app, chop, putBack).open(),
      Undo: async () => {
        if (!(await putBack())) new Notice("The note has changed since the chop, so it was left as it is.");
      },
    });
    const offer = { note, chop, withdraw: () => buttons.Undo.remove() };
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
    const ignored = this.ignores.moved(note.file && note.file.path, text, reversal);
    const applied = reversal.length > 0 && (await note.apply(text, reversal));
    if (!applied) chop.standing = standing;
    else if (ignored.length > 0) this.ignores.add(note.file.path, chop.text(), ignored);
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
    if (this.reviewing) this.reviewing.modal.close();
  }

  // watching reports whether any notice could still undo a chop of file.
  watching(file) {
    return [...this.offers].some((offer) => offer.note.is(file));
  }
}

module.exports = { Chopper };
