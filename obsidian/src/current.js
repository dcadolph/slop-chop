/* The note in front, and what the last check said about it. The panel and the status bar both read
   from here, so they always agree. */
"use strict";

const marks = require("./marks");
const { editing, noteInFront } = require("./note");
const { Reading } = require("./reading");

// Current follows the note in front for whoever listens.
class Current {
  // constructor takes the plugin, whose engine, live checks, and marker it uses.
  constructor(plugin) {
    this.plugin = plugin;
    this.listeners = new Set();
    this.view = null;
    this.reading = null;
    this.told = false;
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

  // state returns what there is to show. status is "none" with no note in front, "manual" when
  // checking as someone writes is off for want of a worker, "failed" with a message, "starting",
  // "checking" before the first answer, or "ready" with the tells and the score.
  state() {
    const { engine, marker } = this.plugin;
    const { reading, view } = this;
    if (!view) return { status: "none" };
    const { file } = view;
    if (engine.mode === "main") return { status: "manual", file };
    const source = reading || marker.live.notes.get(file);
    if (source && source.error) return { status: "failed", file, message: source.error.message || String(source.error) };
    if (!source || !source.result) return { status: engine.mode === "off" ? "starting" : "checking", file };
    const cm = view.editor && view.editor.cm;
    return {
      status: "ready",
      file,
      ...source.result,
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
    const now = (run) => (tell) => {
      const standing = (cm.state.field(marks.tellsField, false) || []).find((t) => t.id === tell.id);
      return standing && run(cm, standing);
    };
    return {
      fix: now(actions.fix),
      ignore: now(actions.ignore),
      keep: now(actions.keep),
      linked: now(actions.linked),
      canIgnore: true,
      jump: now(marks.jumpTo),
      pick: (tell) => marks.pickTell(cm, tell),
      focus: () => cm.focus(),
    };
  }

  // readingActions returns what can be done with a tell in reading view.
  readingActions(reading) {
    return {
      fix: (tell) => reading.fix(tell),
      ignore: (tell) => reading.ignore(tell),
      keep: (tell) => this.plugin.marker.keep(tell),
      linked: (tell) => reading.linked(tell),
      canIgnore: true,
      jump: (tell) => reading.jump(tell),
      pick: () => {},
      focus: () => this.plugin.app.workspace.setActiveLeaf(reading.view.leaf, { focus: true }),
    };
  }

  // close stops following.
  close() {
    this.listeners.clear();
    if (this.reading) this.reading.close();
    this.reading = null;
  }
}

module.exports = { Current };
