/* The vault chop from the review to the way back: one run or undo at a time, what the scan tab says
   about it, and what is kept on disk. No note changes before the way back is saved. */
"use strict";

const { Batch, CHOPPED, FAILED, MOVED, OFF, READY } = require("./batch");
const { plural } = require("./chop");
const { CHOPPED: STANDS, LastChop } = require("./last-chop");
const { canShow } = require("./show");
const { VaultChanges } = require("./vault-changes");
const { VaultReview } = require("./vault-review");

// The phases of a vault chop. After ENDED and UNDONE the result stays up until someone is done with it.
const IDLE = "idle";
const RUNNING = "running";
const ENDED = "ended";
const UNDOING = "undoing";
const UNDONE = "undone";

// average returns the mean of numbers, rounded.
const average = (numbers) => Math.round(numbers.reduce((sum, n) => sum + n, 0) / numbers.length);

// day returns a time as a date in few words.
const day = (time) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(time);

// reason returns what went wrong, in the words of the error.
const reason = (err) => (err && err.message) || String(err);

// chopped says what a run did to the notes it changed. The scores are left out unless they fell.
function chopped(items) {
  const sum = (part) => items.reduce((n, { made }) => n + made[part], 0);
  const tells = sum("fixed");
  const did = tells > 0 ? `Chopped ${plural(tells, "tell")}` : `Tidied ${plural(sum("changed"), "spot")}`;
  const [before, after] = ["before", "after"].map((part) => average(items.map(({ made }) => made[part])));
  const fell = `${items.length === 1 ? "Its score" : "Their average"} went from ${before} to ${after}.`;
  return `${did} in ${plural(items.length, "note")}.${after < before ? ` ${fell}` : ""}`;
}

// leftAlone says which notes a run did not change, and why.
function leftAlone(batch) {
  const count = (state) => batch.in(state).length;
  const [moved, off, failed, rest] = [count(MOVED), count(OFF), count(FAILED), batch.chosen().length];
  const out = [];
  if (moved === 1) out.push("1 note changed since you reviewed it, so it was left alone.");
  if (moved > 1) out.push(`${moved} notes changed since you reviewed them, so they were left alone.`);
  if (off === 1) out.push("Checking is off for 1 note now, so it was left alone.");
  if (off > 1) out.push(`Checking is off for ${off} notes now, so they were left alone.`);
  if (failed > 0) out.push(`${plural(failed, "note")} could not be chopped.`);
  if (rest > 0) out.push(`Stopped with ${plural(rest, "note")} to go.`);
  return out;
}

// putBack says what an undo did.
function putBack({ back, edited, gone, failed }) {
  const out = [back.length > 0 ? `Put back ${plural(back.length, "note")}.` : "Nothing was put back."];
  if (edited.length === 1) out.push("1 was edited since, so it was left as it is.");
  if (edited.length > 1) out.push(`${edited.length} were edited since, so they were left as they are.`);
  if (gone.length > 0) out.push(`${gone.length} ${gone.length === 1 ? "is" : "are"} no longer there.`);
  if (failed.length > 0) out.push(`${failed.length} could not be changed.`);
  return out.join(" ");
}

// VaultChop runs vault chops for the plugin.
class VaultChop {
  // constructor takes the plugin, which has its scan and its chopper by now.
  constructor(plugin) {
    const { app, chopper, scan } = plugin;
    Object.assign(this, { plugin, app, chopper, scan });
    this.last = new LastChop(app, scan.folder(), chopper);
    this.phase = IDLE;
    this.batch = null;
    this.items = [];
    this.done = 0;
    this.total = 0;
    this.trouble = "";
    this.outcome = null;
    this.window = null;
    this.listeners = new Set();
  }

  // load reads the way back from the last vault chop, once the app is up.
  async load() {
    await this.last.load();
    this.notify();
  }

  // listen calls fn whenever there is something new to show, and returns what stops it.
  listen(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // notify tells the listeners.
  notify() {
    for (const fn of [...this.listeners]) fn();
  }

  // isBusy reports whether notes are being changed.
  isBusy() {
    return this.phase === RUNNING || this.phase === UNDOING;
  }

  // holds reports whether the rows of the scan are to stay where they are.
  holds() {
    return this.phase !== IDLE;
  }

  // itemAt returns the note at a path in the run that is shown, or nothing.
  itemAt(path) {
    return this.holds() ? this.items.find((item) => item.file.path === path) : undefined;
  }

  // review opens the window every vault chop goes through. With join its notes are added to the way back
  // of the run that just ended.
  review(files, join = false) {
    if (this.isBusy() || this.window || files.length === 0) return;
    const batch = new Batch(this.app, this.chopper, files, (file) => Boolean(this.plugin.scope.of(file).off));
    this.show(
      new VaultReview(this.app, batch, {
        replaces: !join && this.last.has() ? day(this.last.at) : "",
        chop: () => this.run(batch, join),
        closed: () => (this.window = null),
      }),
    );
  }

  // showChanges opens the list of what the last vault chop changed.
  showChanges() {
    if (this.isBusy() || this.window || !this.last.has()) return;
    this.show(
      new VaultChanges(this.app, this.last.paths(), {
        look: (path) => this.last.look(path),
        putBack: (path, index) => this.last.putBack(path, index, (...args) => this.tintBack(...args)),
        undo: async (paths) => {
          const out = await this.undo(paths);
          return { ...out, message: putBack(out) };
        },
        closed: () => {
          this.window = null;
          this.notify();
        },
      }),
    );
  }

  // show opens a window.
  show(window) {
    this.window = window;
    window.open();
  }

  // moved hears that a note may have changed, for a review of it that is open.
  moved(file) {
    if (this.window && this.window.moved) this.window.moved(file);
  }

  // run saves the way back and then makes the ticked changes of a batch, one note at a time.
  async run(batch, join = false) {
    if (this.isBusy()) return;
    this.phase = RUNNING;
    this.trouble = "";
    this.batch = batch;
    this.items = [...(join ? this.items.filter((item) => item.state === CHOPPED) : []), ...batch.items];
    for (const item of batch.in(READY)) if (this.plugin.scope.of(item.file).off) item.state = OFF;
    const chosen = batch.chosen();
    this.done = 0;
    this.total = chosen.length;
    this.notify();
    try {
      if (chosen.length > 0) await this.last.begin(batch.chops(), join);
      await this.make(batch, chosen);
    } catch (err) {
      this.trouble = `Nothing was chopped, because the way back could not be saved: ${reason(err)}`;
    }
    this.phase = ENDED;
    this.notify();
  }

  // make changes the notes, and then drops the way back of the ones that stayed as they were.
  async make(batch, chosen) {
    const step = (item, isDone) => {
      if (!isDone) this.done++;
      else if (item.state === CHOPPED) this.land(item);
      this.notify();
    };
    for (const item of chosen) item.was = this.scan.held(item.file);
    await batch.make(step, (editor, changes) => (editor && canShow(editor.cm) ? this.plugin.stage.freshen(editor.cm, changes) : []));
    const same = new Set();
    for (const item of chosen) {
      // A note can fail after it was changed, and then it needs its way back.
      const changed = item.state === CHOPPED || (item.state === FAILED && (await this.stands(item.file.path)));
      if (!changed) same.add(item.file.path);
    }
    const save = same.size === chosen.length ? this.last.revert() : this.last.drop((path) => same.has(path));
    // What is left over reads as a note that was not chopped.
    await save.catch(() => {});
    this.scan.save();
  }

  // stands reports whether a note reads as the chop left it, or cannot be read.
  async stands(path) {
    try {
      return (await this.last.look(path)).state === STANDS;
    } catch {
      return true;
    }
  }

  // land has the row of a note show its new score.
  land({ file, made, plan }) {
    this.scan.adopt(file, plan.settings, made.chop.text(), made.answer);
  }

  // undo puts back notes of the last vault chop, and returns what became of them.
  async undo(paths = this.last.paths()) {
    const step = () => {
      this.done++;
      this.notify();
    };
    const out = await this.last.undo({ paths, step, before: (...args) => this.tintBack(...args) });
    for (const item of this.items.filter(({ file }) => out.back.includes(file.path))) {
      item.state = UNDONE;
      if (item.was) this.scan.restore(item.file, item.was);
    }
    this.scan.save();
    this.notify();
    return out;
  }

  // undoAll puts back all of it, as the scan tab shows.
  async undoAll() {
    if (this.isBusy() || !this.last.has()) return;
    if (!this.holds()) this.items = [];
    this.phase = UNDOING;
    this.done = 0;
    this.total = this.last.paths().length;
    this.notify();
    this.outcome = await this.undo();
    this.phase = UNDONE;
    this.notify();
  }

  // tintBack returns the effects for words that come back in an editor.
  tintBack(editor, changes) {
    return editor && canShow(editor.cm) ? this.plugin.stage.back(editor.cm, changes) : [];
  }

  // finish clears the result, and the rows sort again. The way back stays.
  finish() {
    if (this.isBusy() || !this.holds()) return;
    this.phase = IDLE;
    this.items = [];
    this.batch = null;
    this.notify();
  }

  // forget drops the way back.
  async forget() {
    await this.last.drop(() => true).catch(() => {});
    this.notify();
  }

  // bar returns what the scan tab says at its top: a text, and what each button does by its label. It is
  // null when there is nothing to say.
  bar() {
    const { batch, done, last, outcome, phase, total } = this;
    const at = Math.max(1, Math.min(done, total));
    const Done = () => this.finish();
    if (phase === RUNNING) {
      if (batch.stopping) return { text: "Stopping after this note…", does: {} };
      return { text: `Chopping ${at} of ${total}`, does: { Stop: () => this.stop() } };
    }
    if (phase === UNDOING) return { text: `Putting back ${Math.min(done + 1, total)} of ${total}`, does: {} };
    const way = last.has() ? { "Show changes": () => this.showChanges(), "Undo all": () => this.undoAll() } : {};
    if (phase === ENDED) return { text: this.result(), does: this.trouble ? { Done } : { ...way, ...this.again(), Done } };
    if (phase === UNDONE) {
      const left = outcome.edited.length + outcome.failed.length > 0 && last.has();
      return { text: putBack(outcome), does: { ...(left ? { "Show those": () => this.showChanges() } : {}), Done } };
    }
    if (!last.has()) return null;
    const text = `Last vault chop: ${plural(last.paths().length, "note")}, ${day(last.at)}.`;
    return { text, does: { ...way, "Forget it": () => this.forget() } };
  }

  // again returns the button that reviews the notes that changed since their review, if there are any.
  again() {
    const files = this.batch.in(MOVED).map((item) => item.file);
    if (files.length === 0) return {};
    return { [files.length === 1 ? "Review it again" : "Review them again"]: () => this.review(files, this.last.has()) };
  }

  // result says how a run ended.
  result() {
    if (this.trouble) return this.trouble;
    const done = this.items.filter((item) => item.state === CHOPPED);
    const undone = this.items.filter((item) => item.state === UNDONE).length;
    const parts = done.length > 0 ? [chopped(done)] : undone > 0 ? [] : ["Nothing was chopped."];
    if (undone > 0) parts.push(`Put back ${plural(undone, "note")}.`);
    return [...parts, ...leftAlone(this.batch)].join(" ");
  }

  // stop ends a run after the note at hand.
  stop() {
    if (this.batch) this.batch.cancel();
    this.notify();
  }

  // close stops everything, for a plugin that is shutting down.
  close() {
    if (this.batch) this.batch.cancel();
    this.listeners.clear();
    if (this.window) this.window.close();
  }
}

module.exports = { VaultChop };
