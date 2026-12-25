/* The note in front, and what the last check said about it. The panel and the status bar both read
   from here, so they always agree. */
"use strict";

const { canFix, isTell } = require("./chop");
const marks = require("./marks");
const { editing, noteInFront } = require("./note");
const { Reading } = require("./reading");

// FALL_MS is how long the score of the panel takes to fall after a chop, and EASE_MS after one fix or
// an undo.
const FALL_MS = 500;
const EASE_MS = 250;

// TELL_MS is how long the status bar shows both scores of a chop.
const TELL_MS = 4000;

// Current follows the note in front for whoever listens. It also carries what a chop has to say: that
// it is running, the state to hold until its beat, how the score should move, and its result.
class Current {
  // constructor takes the plugin, whose engine, live checks, and marker it uses.
  constructor(plugin) {
    this.plugin = plugin;
    this.listeners = new Set();
    this.view = null;
    this.reading = null;
    this.told = false;
    this.sign = "";
    this.busy = null;
    this.held = null;
    this.motion = null;
    this.fell = null;
    this.fellTimer = null;
    this.result = null;
    plugin.marker.live.onChange = (key) => {
      if (this.view && key === this.view.file) this.notify();
    };
  }

  // listen calls fn whenever there may be something new to show, and returns what stops it.
  listen(fn) {
    this.listeners.add(fn);
    this.update();
    return () => {
      this.listeners.delete(fn);
      this.update();
    };
  }

  // update looks again at which note is in front. With nobody listening it follows none.
  update() {
    const { app, marker } = this.plugin;
    this.view = noteInFront(app);
    if (this.view) this.plugin.stage.leave(this.view.editor && this.view.editor.cm);
    if (this.result && !this.shows(this.result.file)) this.result = null;
    this.sign = this.view ? this.plugin.scope.sign(this.view.file) : "";
    const watched = this.view && this.listeners.size > 0;
    const inEditor = editing(this.view);
    marker.live.follow(watched && inEditor ? this.view.file : null);
    const read = watched && !inEditor;
    const { reading, view } = this;
    if (reading && (!read || reading.view !== view || reading.file !== view.file)) {
      reading.close();
      this.reading = null;
    }
    if (read && !this.reading) {
      this.reading = new Reading(this.plugin, view, () => this.notify());
      this.reading.load();
    }
    this.notify();
  }

  // modified hears that a file was saved.
  modified(file) {
    if (this.reading && this.reading.file === file) this.reading.load();
  }

  // recheck reads a note in reading view again, for settings that changed.
  recheck() {
    if (this.reading) this.reading.load();
  }

  // reflag sets which tells of a file are ignored in reading view, after that changed.
  reflag(file, mark) {
    if (this.reading && this.reading.file === file) this.reading.reflag(mark);
  }

  // rescope hears that a note may have been turned on or off, or given another preset.
  rescope() {
    const { reading } = this;
    if (reading && reading.sign !== this.plugin.scope.sign(reading.file)) reading.load();
    // The app reports every note it reads, so only news about this one is passed on.
    const sign = this.view ? this.plugin.scope.sign(this.view.file) : "";
    if (sign !== this.sign) this.notify();
    this.sign = sign;
  }

  // retry checks the note again after a check that failed.
  retry() {
    if (this.reading) this.reading.load();
    else if (this.view) this.plugin.marker.live.retry(this.view.file);
  }

  // notify tells the listeners once, after whatever is going on now. An editor cannot be asked
  // anything in the middle of an update.
  notify() {
    if (this.told) return;
    this.told = true;
    queueMicrotask(() => {
      this.told = false;
      for (const fn of [...this.listeners]) fn();
    });
  }

  // shows reports whether a file is the note in front.
  shows(file) {
    return Boolean(file && this.view && this.view.file && this.view.file.path === file.path);
  }

  // work says on the buttons what is being done to a file, or null when it is over.
  work(file, label) {
    this.busy = label ? { file, label } : null;
    this.notify();
  }

  // hold keeps what is shown of a file as it is until release.
  hold(file) {
    if (!this.shows(file)) return;
    const now = this.state();
    if (now.status !== "ready") return;
    const text = now.text();
    this.held = { file, state: { ...now, running: false, text: () => text } };
  }

  // release shows the note as it is again. With the scores of a chop, the number falls.
  release(file, scores = null) {
    this.held = null;
    this.busy = null;
    window.clearTimeout(this.fellTimer);
    this.fell = null;
    this.motion = null;
    if (scores) {
      this.move(file, { ms: FALL_MS, glint: true });
      if (scores.after < scores.before) {
        this.fell = { file, ...scores };
        this.fellTimer = window.setTimeout(() => {
          this.fell = null;
          this.notify();
        }, TELL_MS);
      }
    }
    this.notify();
  }

  // ease has the next new score of a file move quickly. A rise moves only for an undo.
  ease(file, rise = false) {
    this.move(file, { ms: EASE_MS, rise });
  }

  // move says how the next new score of a file gets there, where motion is wanted.
  move(file, motion) {
    this.motion = this.plugin.moves(window) ? { file, ...motion } : null;
  }

  // goToYours goes to the first tell of the note in front that needs the writer, as Next tell would.
  goToYours() {
    const { actions, tells = [] } = this.state();
    const first = tells.find(({ finding }) => isTell(finding) && !canFix(finding) && !finding.ignored);
    if (first) actions.goTo(first);
  }

  // report puts the result of a chop in the panel, or takes it out with null.
  report(result) {
    this.result = result;
    this.notify();
  }

  // state returns what there is to show, with what a chop adds to it. busy is the label of the work
  // under way, motion how a new score gets there, fell both scores of a chop that was just made, and
  // result what it did.
  state() {
    const mine = (it) => (it && this.shows(it.file) ? it : null);
    const busy = mine(this.busy);
    const extra = { busy: busy && busy.label, motion: mine(this.motion), fell: mine(this.fell), result: mine(this.result) };
    const held = mine(this.held);
    return { ...(held ? held.state : this.checked()), ...extra };
  }

  // checked returns what the last check of the note in front said. status is "none" with no note in front, "off" for a note that
  // is left alone, with folder set when that is for the folder it is in, "manual" when
  // checking as someone writes is off for want of a worker, "failed" with a message, "starting",
  // "checking" before the first answer, or "ready" with the tells and the score.
  checked() {
    const { engine, marker, scope } = this.plugin;
    const { reading, view } = this;
    if (!view) return { status: "none" };
    const { file } = view;
    const { off, unknown } = scope.of(file);
    if (off) return { status: "off", file, folder: off === "folder" };
    if (engine.mode === "main") return { status: "manual", file };
    const source = reading || marker.live.notes.get(file);
    if (source && source.error) return { status: "failed", file, message: source.error.message || String(source.error) };
    if (!source || !source.result) return { status: engine.mode === "off" ? "starting" : "checking", file };
    const cm = view.editor && view.editor.cm;
    return {
      status: "ready",
      file,
      ...source.result,
      unknown,
      running: source.running > 0,
      tells: reading ? reading.tells : cm.state.field(marks.tellsField, false) || [],
      text: () => (reading ? reading.text : cm.state.doc.toString()),
      actions: reading ? this.readingActions(reading) : this.editorActions(cm),
    };
  }

  // editorActions returns what can be done with a tell in an editor. The text may have moved since
  // the tell was listed, so each looks up where it stands now, and one that is gone is left alone.
  editorActions(cm) {
    const { actions } = this.plugin.marker;
    const all = (run) => (tells) => {
      const ids = new Set(tells.map((t) => t.id));
      const standing = (cm.state.field(marks.tellsField, false) || []).filter((t) => ids.has(t.id));
      return standing.length > 0 && run(cm, standing);
    };
    const now = (run) => (tell) => all((_, [standing]) => run(cm, standing))([tell]);
    return {
      fix: all(actions.fix),
      ignore: all(actions.ignore),
      unignore: all(actions.unignore),
      keep: now(actions.keep),
      linked: now(actions.linked),
      canIgnore: true,
      jump: now(marks.jumpTo),
      goTo: now(marks.goTo),
      showPart: ({ offset, length }) => this.plugin.stage.point(cm, offset, offset + length),
      pick: (tell) => marks.pickTell(cm, tell),
      focus: () => cm.focus(),
    };
  }

  // readingActions returns what can be done with a tell in reading view.
  readingActions(reading) {
    const { plugin } = this;
    const { file } = reading;
    const findings = (tells) => tells.map((t) => t.finding);
    return {
      fix: (tells) => reading.fix(tells),
      ignore: (tells) => plugin.ignore(file, reading.text, findings(tells)),
      unignore: (tells) => plugin.unignore(file, reading.text, findings(tells)),
      keep: (tell) => plugin.marker.keep(tell),
      linked: (tell) => reading.linked(tell),
      canIgnore: true,
      jump: (tell) => reading.jump(tell),
      goTo: (tell) => reading.jump(tell),
      showPart: ({ offset }) => reading.jump({ from: offset }),
      pick: () => {},
      focus: () => plugin.app.workspace.setActiveLeaf(reading.view.leaf, { focus: true }),
    };
  }

  // close stops following.
  close() {
    this.listeners.clear();
    window.clearTimeout(this.fellTimer);
    if (this.reading) this.reading.close();
    this.reading = null;
  }
}

module.exports = { Current };
