/* Live checking: when to read a note, and handing the answer to every pane that shows it. Panes on
   one note share one check. */
"use strict";

const { markIgnored, showFindings } = require("./marks");

// PAUSE_MS is how long typing has to stop before a check.
const PAUSE_MS = 600;

// SLOW_MS is how long a check may take before the note gets a longer pause, with the edited
// paragraph read by itself in the meantime.
const SLOW_MS = 300;

// AT_ONCE_MS is the pause after a change nobody is typing, such as a fix.
const AT_ONCE_MS = 30;

// Live runs the checks. settings resolves with the engine settings for a file, and scope says which
// files are left alone. fileOf returns the file an editor state shows, or null. ignored
// takes a file and its text and returns the tells to leave out of the score. accept takes those and
// the findings and returns the findings to show. Each note keeps the score of its
// last whole check, and onChange hears a note's key when there is something new to show for it.
class Live {
  constructor({ engine, settings, scope, fileOf, ignored, accept, clock = performance }) {
    Object.assign(this, { engine, settings, scope, fileOf, ignored, accept, clock });
    this.notes = new Map();
    this.ready = false;
    this.enabled = true;
    this.followed = null;
    this.onChange = () => {};
    this.settingsTimer = null;
  }

  // start lets checks run. Before it, the app is still opening the workspace.
  start() {
    this.ready = true;
    for (const note of this.notes.values()) this.schedule(note, AT_ONCE_MS);
  }

  // keyOf returns what a view's checks are shared under: its file, or the view for a text with none.
  keyOf(view) {
    return this.fileOf(view.state) || view;
  }

  // add starts checking a view. A view added with always is checked with underlines off too.
  add(view, always = false) {
    const key = this.keyOf(view);
    let note = this.notes.get(key);
    if (!note) {
      note = { key, views: new Map(), version: 0, timer: null, fullTimer: null, took: 0, edited: null, result: null, running: 0, due: false };
      this.notes.set(key, note);
    }
    note.views.set(view, always);
    this.schedule(note, AT_ONCE_MS);
  }

  // remove stops checking a view, and forgets a note no view shows.
  remove(view) {
    for (const [key, note] of this.notes) {
      if (!note.views.delete(view) || note.views.size > 0) continue;
      this.stop(note);
      this.notes.delete(key);
      this.engine.forget(key);
    }
  }

  // noteOf returns the note a view is checked under.
  noteOf(view) {
    return [...this.notes.values()].find((note) => note.views.has(view));
  }

  // changed hears about every update of a view. typed is false for a change of ours, and for a paste.
  changed(view, changes, typed) {
    let note = this.noteOf(view);
    if (!note || note.key !== this.keyOf(view)) {
      const always = note ? note.views.get(view) : false;
      this.remove(view);
      this.add(view, always);
      note = this.noteOf(view);
    }
    const { doc } = view.state;
    // The app copies an edit to the other panes of the note, which is no new edit.
    if (note.doc && note.doc.eq(doc)) return;
    note.doc = doc;
    let { from, to } = note.edited || { from: Infinity, to: -1 };
    if (note.edited) {
      from = changes.mapPos(from, -1);
      to = changes.mapPos(to, 1);
    }
    changes.iterChangedRanges((_a, _b, start, end) => {
      from = Math.min(from, start);
      to = Math.max(to, end);
    });
    note.edited = { from, to };
    this.engine.changed(note.key, ++note.version);
    this.schedule(note, typed ? PAUSE_MS : AT_ONCE_MS);
    // Typing is not reported, so a long list is not built again on every key.
    if (!typed) this.onChange(note.key);
  }

  // follow has the note under key checked with underlines off too, for the panel and the status
  // bar. Null follows none.
  follow(key) {
    this.followed = key;
    const note = this.notes.get(key);
    if (note && note.due) this.schedule(note, AT_ONCE_MS);
  }

  // retry checks a note again now, after a check that failed.
  retry(key) {
    const note = this.notes.get(key);
    if (!note) return;
    note.error = null;
    this.onChange(key);
    this.schedule(note, 0);
  }

  // recheck reads every open note again, for settings that changed. A burst makes one check.
  recheck() {
    window.clearTimeout(this.settingsTimer);
    this.settingsTimer = window.setTimeout(() => {
      for (const note of this.notes.values()) this.reread(note);
    }, PAUSE_MS / 2);
  }

  // reread drops any check of a note under way and starts a new one.
  reread(note) {
    this.engine.changed(note.key, ++note.version);
    note.edited = null;
    this.schedule(note, 0);
  }

  // rescope reads again the notes that are now to be treated differently.
  rescope() {
    for (const note of this.notes.values()) {
      const [view] = note.views.keys();
      if (note.sign !== this.scope.sign(this.fileOf(view.state))) this.reread(note);
    }
  }

  // reflag sets which tells of a file are ignored, in every pane, after that changed.
  reflag(file, mark) {
    const note = this.notes.get(file);
    if (!note) return;
    for (const pane of note.views.keys()) markIgnored(pane, mark);
    this.onChange(file);
  }

  // clear takes the tells out of a note that is left alone.
  clear(note) {
    note.error = null;
    note.edited = null;
    if (!note.result) return;
    note.result = null;
    for (const pane of note.views.keys()) showFindings(pane, []);
    this.onChange(note.key);
  }

  // schedule plans the next check of a note, replacing one already planned.
  schedule(note, delay) {
    this.stop(note);
    if (!this.ready) return;
    const slow = note.took > SLOW_MS && note.edited && delay === PAUSE_MS;
    const run = (partial) =>
      this.run(note, partial).catch((err) => {
        note.error = err;
        this.onChange(note.key);
      });
    if (slow) note.timer = window.setTimeout(() => run(true), PAUSE_MS);
    note.fullTimer = window.setTimeout(() => run(false), slow ? Math.max(PAUSE_MS, 2 * note.took) : delay);
  }

  // adopt takes the engine's answer for the text a file has now, in place of a check. It is left out
  // when nobody wants one, or when the note reads differently.
  adopt(file, text, answer) {
    const note = this.notes.get(file);
    if (!note || this.engine.mode !== "worker" || this.scope.of(file).off || !this.wanted(note)) return;
    const panes = [...note.views.keys()].filter((pane) => pane.state.doc.toString() === text);
    if (panes.length === 0 || !note.doc || !note.doc.eq(panes[0].state.doc)) return;
    this.stop(note);
    note.error = null;
    note.edited = null;
    note.result = { score: answer.score, band: answer.band };
    const findings = this.accept(file, text, answer.findings, false);
    for (const pane of panes) showFindings(pane, findings);
    this.onChange(note.key);
  }

  // stop cancels what is planned for a note.
  stop(note) {
    window.clearTimeout(note.timer);
    window.clearTimeout(note.fullTimer);
  }

  // wanted reports whether anyone looks at a note's findings.
  wanted(note) {
    return this.enabled || note.key === this.followed || [...note.views.values()].some(Boolean);
  }

  // run checks a note, or only the paragraphs edited since the last full check.
  async run(note, partial) {
    if (note.views.size === 0) return;
    const file = this.fileOf([...note.views.keys()][0].state);
    note.sign = this.scope.sign(file);
    if (this.scope.of(file).off) {
      this.clear(note);
      return;
    }
    note.due = !this.wanted(note);
    if (note.due) return;
    await this.engine.start();
    // On the main thread a check would freeze typing.
    if (this.engine.mode !== "worker") {
      this.onChange(note.key);
      return;
    }
    const settings = await this.settings(file);
    // The note may have been closed or turned off in the meantime.
    if (note.views.size === 0 || this.scope.of(file).off) return;
    const [view] = note.views.keys();
    const { doc } = view.state;
    const { version } = note;
    note.doc = doc;
    const range = partial && note.edited ? paragraphs(doc, note.edited) : null;
    const text = doc.toString();
    const started = this.clock.now();
    note.running++;
    this.onChange(note.key);
    let answer;
    try {
      answer = await this.engine.check(text, settings, { key: note.key, version, range, ignored: range ? [] : this.ignored(file, text) });
    } finally {
      note.running--;
    }
    if (!answer) return;
    note.error = null;
    if (!range) {
      note.result = { score: answer.score, band: answer.band };
      note.took = this.clock.now() - started;
      note.edited = null;
    }
    const findings = this.accept(file, text, answer.findings, Boolean(range));
    for (const pane of note.views.keys()) if (pane.state.doc.eq(doc)) showFindings(pane, findings, range);
    this.onChange(note.key);
  }

  // close cancels everything.
  close() {
    window.clearTimeout(this.settingsTimer);
    for (const note of this.notes.values()) this.stop(note);
    this.notes.clear();
    this.ready = false;
  }
}

// paragraphs grows a range to the blank lines around it.
function paragraphs(doc, { from, to }) {
  let first = doc.lineAt(Math.min(from, doc.length));
  let last = doc.lineAt(Math.min(to, doc.length));
  while (first.number > 1 && first.text.trim()) first = doc.line(first.number - 1);
  while (last.number < doc.lines && last.text.trim()) last = doc.line(last.number + 1);
  return { start: first.from, end: last.to };
}

module.exports = { Live, PAUSE_MS, paragraphs };
