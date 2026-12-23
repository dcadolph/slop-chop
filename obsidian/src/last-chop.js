/* The way back from the last vault chop, kept on disk so a restart or a crash does not lose it. It holds
   each edit with the words it replaced and a little of the text around it, and never a whole note. */
"use strict";

const { Chop, applyChanges } = require("./chop");
const { hash } = require("./ignores");
const { Note } = require("./note");

// STORE is the file in the plugin's folder, and FRESH the one a new version is written to first. One of
// the two is whole at every moment, so a crash in the middle of a save loses nothing.
const STORE = "last-chop.json";
const FRESH = "last-chop.new.json";

// FORMAT is the shape of the store. A store of another shape is not read.
const FORMAT = 1;

// AROUND is how many characters are kept on each side of an edit, to find it again in an edited note.
const AROUND = 32;

// KEEP_MS is how long the way back is kept.
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

// How a note stands: CHOPPED reads as the chop left it, UNDONE reads as it did before, EDITED reads as
// neither, and GONE is no longer there.
const CHOPPED = "chopped";
const UNDONE = "undone";
const EDITED = "edited";
const GONE = "gone";

// The editor may hold a note without the carriage returns the file has.
const bare = (text) => text.replace(/\r\n?/g, "\n");
const returned = (text) => text.replace(/\n/g, "\r\n");

// recordOf returns what is kept of a chop: a hash of the text before and after, and each edit as it
// stands in the text after.
function recordOf(chop) {
  const text = chop.text();
  return {
    before: hash(chop.before),
    after: hash(text),
    returns: text.includes("\r\n"),
    edits: chop.reversal().map(({ from, to, insert }) => editAt(text, from, to, insert)),
  };
}

// editAt returns an edit that put the text between two places where was stood.
function editAt(text, from, to, was) {
  return { at: from, was, now: text.slice(from, to), left: text.slice(Math.max(0, from - AROUND), from), right: text.slice(to, to + AROUND) };
}

// stateOf reports how a text stands to a record, and whether it is loose, without the carriage returns
// the note had.
function stateOf(record, text) {
  const forms = record.returns && !text.includes("\r") ? [text, returned(text)] : [text];
  for (const form of forms) {
    const sign = hash(form);
    if (sign === record.after) return { state: CHOPPED, loose: form !== text };
    if (sign === record.before) return { state: UNDONE, loose: form !== text };
  }
  return { state: EDITED, loose: record.returns && !text.includes("\r") };
}

// loosened returns an edit as it stands in the text without carriage returns. Each line break before it
// was one character more.
function loosened(edit, text) {
  let { at } = edit;
  for (let i = text.indexOf("\n"); i >= 0 && i < at - 1; i = text.indexOf("\n", i + 1)) at--;
  return { at, was: bare(edit.was), now: bare(edit.now), left: bare(edit.left), right: bare(edit.right) };
}

// find returns the one place of an edit in a text by the words around it, or -1 when there is none or
// more than one.
function find({ now, left, right }, text) {
  const words = left + now + right;
  const at = words ? text.indexOf(words) : -1;
  return at < 0 || text.includes(words, at + 1) ? -1 : at + left.length;
}

// rebuild returns the chop of a record as it stands in a text, with the state of the note, and for each
// edit its index in that chop, or -1 for one that cannot be found.
function rebuild(record, text) {
  const { state, loose } = stateOf(record, text);
  if (state === UNDONE) return { state, chop: new Chop(text, []), indexes: record.edits.map(() => -1) };
  const edits = loose ? record.edits.map((edit) => loosened(edit, text)) : record.edits;
  if (state === CHOPPED) {
    const exact = assemble(edits, text, (edit) => edit.at);
    const before = loose ? returned(exact.chop.before) : exact.chop.before;
    if (!exact.indexes.includes(-1) && hash(before) === record.before) return { state, ...exact };
  }
  return { state: EDITED, ...assemble(edits, text, (edit) => find(edit, text)) };
}

// repaired returns a record without the one edit that was put back just before the app closed, which the
// store did not hear of. Only the hash of the text before the chop can prove which one, so any other
// record is returned as it is.
function repaired(record, text) {
  if (stateOf(record, text).state !== EDITED) return record;
  for (let gone = 0; gone < record.edits.length; gone++) {
    const { at, was, now } = record.edits[gone];
    if (!text.startsWith(was, at)) continue;
    const rest = record.edits.filter((_, i) => i !== gone).map((e) => (e.at > at ? { ...e, at: e.at + was.length - now.length } : e));
    const { chop, indexes } = assemble(rest, text, (edit) => edit.at);
    if (!indexes.includes(-1) && hash(chop.before) === record.before) return recordOf(chop);
  }
  return record;
}

// assemble returns the chop that made the edits where placed says they stand. One that is not there, or
// that shares text with the one before it, is left out.
function assemble(edits, text, placed) {
  const found = edits
    .map((edit, i) => ({ ...edit, i, from: placed(edit) }))
    .filter(({ from, now }) => from >= 0 && text.startsWith(now, from))
    .sort((a, b) => a.from - b.from || a.i - b.i);
  const indexes = edits.map(() => -1);
  const kept = [];
  for (const edit of found) {
    const last = kept.at(-1);
    if (last && edit.from < last.from + last.now.length) continue;
    indexes[edit.i] = kept.push(edit) - 1;
  }
  let shift = 0;
  const made = kept.map(({ from, was, now }) => {
    const start = from - shift;
    shift += now.length - was.length;
    return { start, end: start + was.length, text: now };
  });
  const before = applyChanges(text, kept.map(({ from, was, now }) => ({ from, to: from + now.length, insert: was })));
  return { chop: new Chop(before, made), indexes };
}

// LastChop keeps the last vault chop and takes it back, whole or in parts.
class LastChop {
  // constructor takes the app, the folder of the plugin, and what puts edits of a chop back.
  constructor(app, folder, chopper) {
    Object.assign(this, { app, folder, chopper });
    this.at = 0;
    this.notes = new Map();
    this.earlier = { at: 0, notes: new Map() };
    this.loading = null;
    this.working = Promise.resolve();
  }

  // load reads the store, once. The newer file is there only when a save was broken off after it.
  load() {
    this.loading ||= (async () => {
      for (const name of [FRESH, STORE]) {
        const saved = await this.read(name);
        if (!saved) continue;
        this.at = saved.at;
        this.notes = new Map(Object.entries(saved.notes));
        break;
      }
      if (this.notes.size > 0 && !this.has()) await this.forget();
    })();
    return this.loading;
  }

  // read returns what one file holds, or null when it is missing or broken.
  async read(name) {
    const { adapter } = this.app.vault;
    const path = `${this.folder}/${name}`;
    try {
      const saved = (await adapter.exists(path)) ? JSON.parse(await adapter.read(path)) : null;
      return saved && saved.format === FORMAT ? saved : null;
    } catch {
      return null;
    }
  }

  // has reports whether there is a chop to take back.
  has() {
    return this.notes.size > 0 && Date.now() - this.at < KEEP_MS;
  }

  // paths returns the notes there is a way back for.
  paths() {
    return this.has() ? [...this.notes.keys()] : [];
  }

  // begin replaces what is kept with the chops about to be made, a map of path to Chop, or with join adds
  // them to it. Nothing may be changed until it resolves. When it fails, what was kept before still is.
  begin(chops, join = false) {
    return this.alone(async () => {
      await this.load();
      const { at, notes } = this;
      this.at = Date.now();
      const records = [...chops].map(([path, chop]) => [path, recordOf(chop)]);
      this.notes = new Map([...(join ? notes : []), ...records]);
      try {
        await this.write();
      } catch (err) {
        Object.assign(this, { at, notes });
        throw err;
      }
      this.earlier = { at, notes };
    });
  }

  // revert keeps what was kept before the last begin, for a run that changed nothing.
  revert() {
    return this.alone(async () => {
      Object.assign(this, this.earlier);
      await this.save();
    });
  }

  // drop forgets the notes a function picks.
  drop(picks) {
    return this.alone(async () => {
      const gone = [...this.notes.keys()].filter(picks);
      gone.forEach((path) => this.notes.delete(path));
      if (gone.length > 0) await this.save();
    });
  }

  // stand returns the note at a path, and the chop of its record as it stands there now. The note is null
  // when it is gone.
  async stand(path) {
    const note = this.note(path);
    if (!note || !this.notes.has(path)) return { note: null, state: GONE, indexes: [] };
    const text = await note.read();
    this.notes.set(path, repaired(this.notes.get(path), text));
    return { note, ...rebuild(this.notes.get(path), text) };
  }

  // look returns how a note stands and each edit with its words, and whether it can be put back.
  async look(path) {
    const { state, indexes } = await this.stand(path);
    const { edits } = this.notes.get(path) || { edits: [] };
    return { state, changes: edits.map(({ was, now, left, right }, i) => ({ was, now, left, right, standing: indexes[i] >= 0 })) };
  }

  // undo puts back the given notes, all of them unless told, where they still read as the chop left
  // them. It returns the paths it put back, the ones that were edited since, and the ones that are gone.
  // before is as in Chopper.make, and step hears each note as it is done.
  undo({ paths = this.paths(), before, step = () => {} } = {}) {
    return this.alone(async () => {
      const out = { back: [], edited: [], gone: [], failed: [] };
      for (const path of paths) {
        if (!this.notes.has(path)) continue;
        try {
          const { note, state, chop } = await this.stand(path);
          if (!note) out.gone.push(path);
          else {
            const back = state === CHOPPED && (await this.chopper.putBack(note, chop, [], before));
            if (back) out.back.push(path);
            else if (state !== UNDONE) out.edited.push(path);
            if (back || state === UNDONE) this.notes.delete(path);
          }
        } catch {
          out.failed.push(path);
        }
        step(path);
      }
      // A note that is back reads as it did before, so a save that fails here costs nothing.
      await this.save().catch(() => {});
      return out;
    });
  }

  // putBack puts one edit of a note back, also in a note edited since, and reports whether it could.
  putBack(path, index, before) {
    return this.alone(async () => {
      const { note, chop, indexes } = await this.stand(path);
      if (!(indexes[index] >= 0) || !(await this.chopper.putBack(note, chop, [indexes[index]], before))) return false;
      this.settle(path, index, chop, indexes);
      // The note is changed by now. An older store finds the other edits by the words around them.
      await this.save().catch(() => {});
      return true;
    });
  }

  // settle drops an edit that was put back and has the others follow the text as it reads now.
  settle(path, index, chop, indexes) {
    const record = this.notes.get(path);
    const text = chop.text();
    const back = chop.reversal();
    const standing = chop.standing.map((on, i) => (on ? i : -1)).filter((i) => i >= 0);
    const rest = record.edits.map((edit, i) => {
      const change = back[standing.indexOf(indexes[i])];
      return change ? editAt(text, change.from, change.to, change.insert) : edit;
    });
    rest.splice(index, 1);
    if (rest.length === 0) this.notes.delete(path);
    else if (indexes.includes(-1)) this.notes.set(path, { ...record, edits: rest });
    else {
      const before = applyChanges(text, back);
      this.notes.set(path, { before: hash(before), after: hash(text), returns: text.includes("\r\n"), edits: rest });
    }
  }

  // rename has what is kept follow a note, or the notes of a folder.
  rename(from, to) {
    const under = (path) => path === from || path.startsWith(from + "/");
    if (![...this.notes.keys()].some(under)) return Promise.resolve();
    this.notes = new Map([...this.notes].map(([path, record]) => [under(path) ? to + path.slice(from.length) : path, record]));
    return this.alone(() => this.save()).catch(() => {});
  }

  // remove drops a deleted note, or the notes of a folder.
  remove(path) {
    return this.drop((p) => p === path || p.startsWith(path + "/")).catch(() => {});
  }

  // forget drops everything, on disk too.
  async forget() {
    this.notes = new Map();
    const { adapter } = this.app.vault;
    for (const name of [FRESH, STORE]) {
      const path = `${this.folder}/${name}`;
      if (await adapter.exists(path)) await adapter.remove(path);
    }
  }

  // note returns a note by its path, or null.
  note(path) {
    const file = this.app.vault.getMarkdownFiles().find((f) => f.path === path);
    return file ? new Note(this.app, { file }) : null;
  }

  // alone runs work once the work before it is done.
  alone(work) {
    const done = this.working.then(work);
    this.working = done.catch(() => {});
    return done;
  }

  // save writes what is left, or removes the store when nothing is.
  save() {
    return this.notes.size > 0 ? this.write() : this.forget();
  }

  // write saves the store beside the old one, reads it back, and only then puts it in its place.
  async write() {
    const { adapter } = this.app.vault;
    const [fresh, store] = [FRESH, STORE].map((name) => `${this.folder}/${name}`);
    const text = JSON.stringify({ format: FORMAT, at: this.at, notes: Object.fromEntries(this.notes) });
    await adapter.write(fresh, text);
    if ((await adapter.read(fresh)) !== text) throw new Error("the file did not read back as it was written");
    if (await adapter.exists(store)) await adapter.remove(store);
    await adapter.rename(fresh, store);
  }
}

module.exports = { AROUND, CHOPPED, EDITED, FRESH, GONE, KEEP_MS, LastChop, STORE, UNDONE };
