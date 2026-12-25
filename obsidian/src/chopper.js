/* Chopping a note: ask the engine, apply the edits, and say what happened with a way back. */
"use strict";

const { Notice } = require("obsidian");
const { Chop, canFix, isTell, mover, needYou, summary, touches, within } = require("./chop");
const { ChangesModal } = require("./changes-modal");
const { lined, tellsField } = require("./marks");
const { Note, editing } = require("./note");
const { NOTICE_MS, showNotice } = require("./notice");
const { ReviewModal } = require("./review-modal");
const { CLEAN, habitsIn } = require("./score");
const { CHOP, canShow, whereabouts } = require("./show");

// WAIT_MS is how long a chop may take before a notice says it is running.
const WAIT_MS = 500;

// inside returns the findings that touch one of the ranges.
function inside(findings, ranges) {
  return findings.filter((f) => ranges.some((r) => f.start < r.to && f.end > r.from));
}

// covered returns where the tells stand that a chop of a view, or of ranges of it, is about to fix.
function covered(view, ranges) {
  return (view.state.field(tellsField, false) || []).filter(
    ({ finding, from, to }) =>
      isTell(finding) && canFix(finding) && !finding.ignored && (!ranges || within(ranges, { start: from, end: to })),
  );
}

// Chopper runs chops for the plugin.
class Chopper {
  // constructor takes the app, the engine client, a function that resolves with the engine settings
  // for a file, the ignored tells, what opens the panel, and where a chop is seen: the stage, the
  // current note, the live checks, and what reports whether the panel is on screen.
  constructor(app, engine, settings, ignores, openPanel, { stage, current, live, panelShown } = {}) {
    this.app = app;
    this.engine = engine;
    this.settings = settings;
    this.ignores = ignores;
    Object.assign(this, { openPanel, stage, current, live, panelShown });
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
    const label = review ? "Checking…" : "Chopping…";
    const note = new Note(this.app, owner);
    const timer = window.setTimeout(() => {
      if (!this.inPanel(note.file)) waiting = new Notice(label, 0);
    }, WAIT_MS);
    this.stage.finish();
    this.current.work(note.file, label);
    const { cm } = (editing(owner) && owner.editor) || {};
    if (!review && canShow(cm)) this.stage.wind(cm, covered(cm, ranges));
    let shown = false;
    try {
      const plan = await this.plan(note, await note.read(), ranges);
      if (plan.edits.length === 0) this.nothing(plan);
      else if (review) this.review(note, plan);
      else if (!(shown = await this.apply(note, plan))) {
        new Notice("The note changed during the chop, so nothing was applied. Try again.");
      }
    } catch (err) {
      new Notice("Could not chop: " + ((err && err.message) || err));
    } finally {
      window.clearTimeout(timer);
      if (waiting) waiting.hide();
      this.running = false;
      if (!shown) {
        this.stage.drop(cm);
        this.current.work(note.file, null);
      }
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

  // count resolves with how many tells stand in ranges of a text and how many of them a chop fixes.
  async count(note, text, ranges) {
    const { edits, shown } = await this.plan(note, text, ranges);
    return { tells: inside(shown, ranges).filter(isTell).length, fixes: new Chop(text, edits).fixed(shown) };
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
      apply: (now, ticked, close) => this.apply(note, now, ticked, close),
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

  // apply makes the ticked changes of a plan where they can be seen, and says on the beat what it did.
  // It reports whether the note still read as planned. close runs just before the note changes.
  async apply(note, plan, ticked, close = () => {}) {
    let act = null;
    let where = null;
    const before = (editor, changes) => {
      close();
      const { cm } = editor || {};
      if (editing(note.owner) && editor === note.owner.editor && canShow(cm)) {
        where = whereabouts(cm, changes);
        act = this.stage.strike(cm, changes, CHOP, lined(cm));
      }
      this.current.work(note.file, "Chopping…");
      this.current.hold(note.file);
      return act ? act.effects : [];
    };
    let made;
    try {
      made = await this.make(note, plan, ticked, { before });
    } catch (err) {
      this.current.release(note.file);
      throw err;
    }
    if (!made) return false;
    const beat = (how) => {
      this.current.release(note.file, how === "beat" ? { before: made.before, after: made.after } : null);
      if (how !== "undone") this.offer(note, made, where);
    };
    if (note.file) this.live.adopt(note.file, made.chop.text(), made.answer);
    if (act) act.start(beat);
    else beat("beat");
    return true;
  }

  // make makes the ticked changes of a plan, all of them unless told, and returns the chop with its
  // counts and both scores. yours says that all the tells left in the note, and there are some, take the
  // writer's own words. It returns null, with nothing changed, when the note no longer reads as
  // planned. before hears the editor, or null, and the changes just ahead of them, and returns the
  // effects to go with them. options go to the engine.
  async make(note, plan, ticked = plan.edits.map(() => true), { before = () => [], ...options } = {}) {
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
    if (!(await note.apply(text, chop.changes(), (editor) => before(editor, chop.changes())))) return null;
    if (ignored.length > 0) this.ignores.add(note.file.path, chop.text(), ignored);
    const left = after.findings.filter((f) => !ignored.some((t) => t.rule === f.rule && t.start === f.start && t.end === f.end));
    const remaining = ranges ? inside(left, ranges.map((r) => chop.after(r))) : left;
    // A change someone turned down needs nothing more from them.
    const settled = declined.map((e) => {
      const { from, to } = chop.after({ from: e.start, to: e.end });
      return { start: from, end: to };
    });
    const open = remaining.filter((f) => isTell(f) && !settled.some((e) => touches(e, f)));
    return {
      chop,
      answer: after,
      fixed: chop.fixed(shown),
      changed: chosen.length,
      left: open.length,
      yours: !ranges && open.length > 0 && !open.some(canFix),
      before: found.score.value,
      after: after.score.value,
    };
  }

  // inPanel reports whether the panel is on screen with a file in it.
  inPanel(file) {
    return this.current.shows(file) && this.panelShown();
  }

  // offer says what a chop did, in the panel when that is on screen and in a notice when not. Undo
  // works only while the note reads as the chop left it, so it goes when the note changes. The panel also
  // says where edits are that were all out of sight, and in a note that still scores high it leads to the
  // first tell that needs the writer.
  offer(note, made, where) {
    const { chop } = made;
    const before = (editor, changes) => {
      this.current.ease(note.file, true);
      const { cm } = editor || {};
      return editor && editor === note.owner.editor && canShow(cm) ? this.stage.back(cm, changes) : [];
    };
    const putBack = (...indexes) => this.putBack(note, chop, indexes, before);
    const does = {
      "Show changes": () => new ChangesModal(this.app, chop, putBack).open(),
      Undo: async () => {
        if (!(await putBack())) new Notice("The note has changed since the chop, so it was left as it is.");
      },
    };
    const offer = { note, chop };
    this.offers.add(offer);
    if (this.inPanel(note.file)) {
      const last = made.yours && made.after >= CLEAN && this.engine.mode === "worker";
      const go = last ? { [made.left === 1 ? "Go to it" : "Go to the first"]: () => this.current.goToYours() } : {};
      const result = { file: note.file, message: summary(made, { where, last }), does: { ...go, ...does } };
      offer.withdraw = () => this.current.result === result && this.current.report(null);
      this.current.report(result);
    } else {
      const buttons = showNotice(summary(made), does);
      offer.withdraw = () => buttons.Undo.remove();
      offer.timer = window.setTimeout(() => this.offers.delete(offer), NOTICE_MS * 2);
    }
    // Someone may have typed in the middle of the show.
    const [editor] = note.editors();
    if (editor) this.changed(note.file, editor.getValue());
  }

  // putBack takes edits out of the note again, all of them when no index is given, and reports
  // whether the note still read as the chop left it. before is as in make.
  async putBack(note, chop, indexes, before = () => []) {
    const text = chop.text();
    const reversal = chop.reversal(...indexes);
    const standing = chop.standing;
    // The editor reports the change while it is applied, so the chop has to match it by then.
    chop.putBack(...indexes);
    const ignored = this.ignores.moved(note.file && note.file.path, text, reversal);
    const applied = reversal.length > 0 && (await note.apply(text, reversal, (editor) => before(editor, reversal)));
    if (!applied) chop.standing = standing;
    else if (ignored.length > 0) this.ignores.add(note.file.path, chop.text(), ignored);
    if (applied && !chop.standing.includes(true)) this.settled(chop);
    return applied;
  }

  // settled takes down what the panel says of a chop that is all undone.
  settled(chop) {
    for (const offer of this.offers) {
      if (offer.chop !== chop) continue;
      offer.withdraw();
      this.offers.delete(offer);
    }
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
    for (const offer of this.offers) window.clearTimeout(offer.timer);
    this.offers.clear();
    if (this.reviewing) this.reviewing.modal.close();
  }

  // watching reports whether any notice could still undo a chop of file.
  watching(file) {
    return [...this.offers].some((offer) => offer.note.is(file));
  }
}

module.exports = { Chopper };
