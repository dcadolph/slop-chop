/* The vault scan: the score of every note, worked out one note at a time and kept with the plugin,
   so the next scan reads only what changed. It never changes a note. */
"use strict";

const { canFix, isTell } = require("./chop");
const { BACKGROUND } = require("./engine");
const { hash } = require("./ignores");
const { isShort, summarize } = require("./score");

// STORE is the file in the plugin's folder that holds the results. It is a cache, apart from the
// settings, so saving a setting never writes it.
const STORE = "scan.json";

// FORMAT is the shape of the store. A store of another shape is not read.
const FORMAT = 3;

// TOO_LONG is the size in bytes past which a note is left out. One check cannot be broken off, and
// the open note would wait on it for many seconds.
const TOO_LONG = 500000;

// GIVE_UP is how many notes in a row may fail before the scan stops.
const GIVE_UP = 3;

// SAVE_EVERY is how many notes are checked between saves, so closing the app loses little.
const SAVE_EVERY = 200;

// SETTLE_MS is how long a note must rest after a change before its row is worked out again.
const SETTLE_MS = 2000;

// NO_WORKER is why there is no scan when the engine runs on the app's own thread.
const NO_WORKER = "Scanning needs the engine to run in the background, and it could not start there.";

// countsOf returns the numbers of a row from an answer of the engine and its findings, with ignored set
// on the ones that are. worst is the score of the one bad part of a note that is clean but for it, or 0.
function countsOf(findings, { score, band }) {
  const { count, part } = summarize({ tells: findings.map((finding) => ({ finding })), score, band });
  const fixable = findings.filter((f) => isTell(f) && canFix(f) && !f.ignored).length;
  return { score: score.value, fixable, tells: count, words: score.words, worst: part ? part.value : 0 };
}

// Scan holds the results for a vault and works through the notes that need one.
class Scan {
  // constructor takes the plugin, and what names the engine, which changes when the engine does.
  constructor(plugin, engineName) {
    Object.assign(this, { plugin, engineName, app: plugin.app });
    this.entries = new Map();
    this.queue = new Map();
    this.failed = new Set();
    this.listeners = new Set();
    this.touched = new Map();
    this.version = 0;
    this.done = 0;
    this.total = 0;
    this.unsaved = 0;
    this.busy = false;
    this.problem = null;
    this.working = null;
    this.loading = null;
    this.writing = Promise.resolve();
    this.loaded = false;
    this.filled = 0;
    this.closed = false;
  }

  // folder returns the folder of the plugin, and path where the results are kept in it.
  folder() {
    const { manifest } = this.plugin;
    return manifest.dir || `${this.app.vault.configDir}/plugins/${manifest.id}`;
  }

  path() {
    return `${this.folder()}/${STORE}`;
  }

  // load reads the saved results, once. A store that is missing or cannot be read is an empty one.
  load() {
    this.loading ||= (async () => {
      const { adapter } = this.app.vault;
      try {
        if (!(await adapter.exists(this.path()))) return;
        const saved = JSON.parse(await adapter.read(this.path()));
        if (saved.format !== FORMAT) return;
        for (const [path, entry] of Object.entries(saved.notes)) {
          const [mtime, sign, ignored, score, fixable, tells, words, worst] = entry;
          this.entries.set(path, { mtime, sign, ignored, score, fixable, tells, words, worst });
        }
      } catch {
        this.entries.clear();
      } finally {
        this.loaded = true;
      }
    })();
    return this.loading;
  }

  // save writes the results. Writes wait for one another, and a failed one costs only a longer scan.
  save() {
    this.unsaved = 0;
    this.writing = this.writing
      .then(() => {
        const notes = {};
        for (const [path, e] of this.entries) notes[path] = [e.mtime, e.sign, e.ignored, e.score, e.fixable, e.tells, e.words, e.worst];
        return this.app.vault.adapter.write(this.path(), JSON.stringify({ format: FORMAT, notes }));
      })
      .catch(() => {});
    return this.writing;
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

  // signer returns a function that signs what a note is checked with: the engine and the settings.
  // Notes with the same preset share a sign, so it is worked out once for each.
  signer() {
    const signs = new Map();
    return (file) => {
      const { preset } = this.plugin.scope.of(file);
      if (!signs.has(preset)) signs.set(preset, hash(this.engineName() + JSON.stringify(this.plugin.settingsFor(file))));
      return signs.get(preset);
    };
  }

  // ignoredIn signs what is ignored in a note, which its score leaves out.
  ignoredIn(file) {
    return hash(JSON.stringify(this.plugin.ignores.notes[file.path] || []));
  }

  // isFresh reports whether the result of a note still holds.
  isFresh(file, sign) {
    const entry = this.entries.get(file.path);
    return Boolean(entry) && entry.mtime === file.stat.mtime && entry.sign === sign(file) && entry.ignored === this.ignoredIn(file);
  }

  // notes returns the notes a scan covers.
  notes() {
    return this.app.vault.getMarkdownFiles().filter((file) => !this.plugin.scope.of(file).off);
  }

  // prepare gets ready to say which results hold, which takes the saved ones and the preset names.
  async prepare() {
    await this.load();
    await this.plugin.scope.learn();
  }

  // start scans the notes that have no result that holds, the last changed first.
  async start() {
    if (this.busy) return;
    this.busy = true;
    this.problem = null;
    this.failed.clear();
    this.done = this.total = 0;
    const version = ++this.version;
    this.notify();
    try {
      await this.prepare();
    } catch (err) {
      this.stop(version, err);
      return;
    }
    if (version !== this.version || this.closed) return;
    const all = new Set(this.app.vault.getMarkdownFiles().map((file) => file.path));
    for (const path of [...this.entries.keys()]) if (!all.has(path)) this.entries.delete(path);
    const sign = this.signer();
    this.notes()
      .filter((file) => file.stat.size <= TOO_LONG && !this.isFresh(file, sign))
      .sort((a, b) => b.stat.mtime - a.stat.mtime)
      .forEach((file) => this.queue.set(file.path, file));
    this.total = this.queue.size;
    this.filled = version;
    this.notify();
    this.work();
  }

  // stop ends the scan of a version, with what went wrong if something did.
  stop(version, problem = null) {
    if (version !== this.version) return;
    this.busy = false;
    this.problem = problem;
    this.queue.clear();
    if (!this.closed) this.notify();
  }

  // cancel stops the scan and keeps what is done.
  cancel() {
    if (!this.busy) return;
    const { version } = this;
    this.stop(version);
    this.version++;
    this.plugin.engine.changed(this, this.version);
  }

  // work goes through the queue, one note at a time. There is only ever one of it.
  work() {
    this.working ||= this.drain().finally(() => {
      this.working = null;
      // More can be asked for while the results of the last are saved.
      if ((this.queue.size > 0 || this.isDone()) && !this.closed) this.work();
    });
    return this.working;
  }

  // isDone reports whether a scan has nothing left to check. One still getting ready is not done.
  isDone() {
    return this.busy && this.filled === this.version && this.queue.size === 0;
  }

  // drain checks the queued notes until none are left.
  async drain() {
    const { engine } = this.plugin;
    let failures = 0;
    while (this.queue.size > 0 && !this.closed) {
      const [[path, file]] = this.queue;
      const { version } = this;
      try {
        await engine.start();
        if (engine.mode !== "worker") throw new Error(NO_WORKER);
      } catch (err) {
        this.stop(version, err);
        this.queue.clear();
        break;
      }
      if (version !== this.version) continue;
      this.queue.delete(path);
      try {
        const done = await this.check(file, version);
        if (!done || version !== this.version) continue;
        failures = 0;
        this.failed.delete(path);
        if (++this.unsaved >= SAVE_EVERY) this.save();
      } catch (err) {
        if (this.closed || version !== this.version) continue;
        this.entries.delete(path);
        this.failed.add(path);
        if (++failures === GIVE_UP) this.stop(version, err);
      }
      this.done++;
      this.notify();
    }
    if (this.isDone()) this.stop(this.version);
    if (this.unsaved > 0) await this.save();
  }

  // check works out the result of one note, and reports whether it did. Live checks go first.
  async check(file, version) {
    const { engine, ignores } = this.plugin;
    const { mtime } = file.stat;
    const settings = await this.plugin.engineSettings(file);
    const sign = this.signer()(file);
    const ignored = this.ignoredIn(file);
    const text = await this.app.vault.cachedRead(file);
    const answer = await engine.check(text, settings, {
      key: this,
      version,
      priority: BACKGROUND,
      ignored: ignores.locate(file.path, text),
    });
    if (!answer) return false;
    const counts = countsOf(ignores.mark(file.path, text, answer.findings), answer);
    // The path is read again, since the note may have been renamed while it was checked.
    this.entries.set(file.path, { mtime, sign, ignored, ...counts });
    return true;
  }

  // adopt takes the engine's answer for a note that was just changed, in place of a check.
  adopt(file, settings, text, answer) {
    const { ignores } = this.plugin;
    const sign = hash(this.engineName() + JSON.stringify(settings));
    const counts = countsOf(ignores.mark(file.path, text, answer.findings), answer);
    this.entries.set(file.path, { mtime: file.stat.mtime, sign, ignored: this.ignoredIn(file), ...counts });
    this.unsaved++;
  }

  // held returns the result of a note if it still holds, and restore puts it back for a note that reads
  // as it did then.
  held(file) {
    return this.isFresh(file, this.signer()) ? this.entries.get(file.path) : null;
  }

  restore(file, entry) {
    this.entries.set(file.path, { ...entry, mtime: file.stat.mtime, ignored: this.ignoredIn(file) });
    this.unsaved++;
  }

  // state returns what there is to show: rows for the scored notes, highest first, how many notes were
  // left out as short, as long, or as failed, how many wait for a scan, and how many had one under other
  // settings or rules. A note that keep picks has a row even when it is short.
  state(keep = () => false) {
    const sign = this.signer();
    const out = { rows: [], short: 0, long: 0, failed: 0, waiting: 0, outdated: 0 };
    for (const file of this.notes()) {
      const entry = this.entries.get(file.path);
      const known = entry && entry.sign === sign(file);
      if (file.stat.size > TOO_LONG) out.long++;
      else if (this.failed.has(file.path)) out.failed++;
      else {
        if (entry && !known) out.outdated++;
        else if (!this.isFresh(file, sign)) out.waiting++;
        if (known && isShort(entry.words) && !keep(file.path)) out.short++;
        else if (known) out.rows.push({ file, ...entry });
      }
    }
    out.rows.sort((a, b) => b.score - a.score || b.tells - a.tells || a.file.path.localeCompare(b.file.path));
    return out;
  }

  // touch hears that a note, or what is ignored in it, changed. While someone looks at the results, the
  // row of a note that has one is worked out again once the note rests.
  touch(file) {
    if (this.listeners.size === 0 || !this.entries.has(file.path)) return;
    this.touched.set(file.path, file);
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const sign = this.signer();
      for (const [path, note] of this.touched) {
        if (this.queue.has(path) || this.plugin.scope.of(note).off || this.isFresh(note, sign)) continue;
        if (note.stat.size > TOO_LONG) continue;
        this.queue.set(path, note);
        this.total++;
      }
      this.touched.clear();
      this.notify();
      this.work();
    }, SETTLE_MS);
  }

  // rename has the results follow a note, or the notes of a folder, to a new path.
  rename(from, to) {
    this.each(from, (path, entry) => this.entries.set(to + path.slice(from.length), entry));
  }

  // forget drops the results of a deleted note or folder.
  forget(path) {
    this.each(path, () => {});
  }

  // each takes out the results at or below a path and visits them, then saves.
  each(path, visit) {
    const hits = [...this.entries].filter(([p]) => p === path || p.startsWith(path + "/"));
    for (const [p, entry] of hits) {
      this.entries.delete(p);
      visit(p, entry);
    }
    if (hits.length === 0) return;
    this.save();
    this.notify();
  }

  // close stops everything.
  close() {
    if (this.unsaved > 0) this.save();
    this.closed = true;
    window.clearTimeout(this.timer);
    this.queue.clear();
    this.listeners.clear();
  }
}

module.exports = { NO_WORKER, SETTLE_MS, Scan, TOO_LONG };
