/* Tells the writer chose to ignore. Each is held by note path, rule, matched text, and a hash of the
   sentence around it, so it lasts while the sentence reads the same and adds nothing to the note. */
"use strict";

// sentences returns where each sentence of text starts and ends. A line break ends one too.
function sentences(text) {
  const out = [];
  const re = /[^\n]*?(?:[.!?]+["'”’)\]]*(?=\s)|(?=\n)|$)/gy;
  while (re.lastIndex < text.length) {
    const from = re.lastIndex;
    re.exec(text);
    if (re.lastIndex > from) out.push({ from, to: re.lastIndex });
    else re.lastIndex = from + 1;
  }
  return out;
}

// hash returns a 53 bit hash of text, which is plenty to tell a note's sentences apart.
function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// Ignores answers for one text at a time. notes is the saved map of path to entries, and save
// is called when it changes.
class Ignores {
  constructor(notes, save) {
    this.notes = notes;
    this.save = save;
  }

  // entry returns what is saved for a finding of text.
  entry(text, all, { rule, match, start, end }) {
    const around = all.filter((s) => s.from < end && s.to > start);
    const body = around.length > 0 ? text.slice(around[0].from, around.at(-1).to) : match;
    return { rule, match, sentence: hash(body.trim()), span: around.length };
  }

  // add ignores findings of the note at path, and returns the entries that are new.
  add(path, text, findings) {
    const all = sentences(text);
    const fresh = [];
    for (const finding of findings) {
      const entry = this.entry(text, all, finding);
      if (this.find(path, entry)) continue;
      (this.notes[path] ||= []).push(entry);
      fresh.push(entry);
    }
    if (fresh.length > 0) this.save();
    return fresh;
  }

  // remove stops ignoring findings of the note at path.
  remove(path, text, findings) {
    const all = sentences(text);
    this.drop(path, findings.map((f) => this.entry(text, all, f)));
  }

  // drop takes entries of the note at path out again.
  drop(path, entries) {
    const gone = new Set(entries.map((e) => this.find(path, e)));
    if (this.notes[path]) this.replace(path, this.notes[path].filter((e) => !gone.has(e)));
  }

  // locate returns the ignored tells of the note at path as they stand in text, with no check needed.
  locate(path, text) {
    const entries = (path && this.notes[path]) || [];
    const all = entries.length > 0 ? sentences(text) : [];
    const out = [];
    for (const { rule, match, sentence } of entries) {
      for (let start = text.indexOf(match); match && start >= 0; start = text.indexOf(match, start + 1)) {
        const tell = { rule, match, start, end: start + match.length };
        if (this.entry(text, all, tell).sentence === sentence) out.push(tell);
      }
    }
    return out;
  }

  // moved returns the ignored tells of the note at path as they stand once changes of ours are made to
  // text. A chop of the words around a tell is no reason to stop ignoring it.
  moved(path, text, changes) {
    return this.locate(path, text)
      .filter((t) => !changes.some((c) => c.from < t.end && c.to > t.start))
      .map((t) => {
        const shift = changes.reduce((n, c) => (c.to <= t.start ? n + c.insert.length - (c.to - c.from) : n), 0);
        return { ...t, start: t.start + shift, end: t.end + shift };
      });
  }

  // mark returns findings of the note at path, with ignored set on the ones that are.
  mark(path, text, findings) {
    const { ignored } = this.split(path, text, findings);
    return findings.map((f) => ({ ...f, ignored: ignored.includes(f) }));
  }

  // find returns the saved entry equal to one, if any.
  find(path, { rule, match, sentence }) {
    return (this.notes[path] || []).find((e) => e.rule === rule && e.match === match && e.sentence === sentence);
  }

  // split sorts findings of the note at path into the ones to show and the ignored ones.
  split(path, text, findings) {
    if (!path || !this.notes[path]) return { shown: findings, ignored: [] };
    const all = sentences(text);
    const shown = [];
    const ignored = [];
    for (const f of findings) (this.find(path, this.entry(text, all, f)) ? ignored : shown).push(f);
    return { shown, ignored };
  }

  // prune forgets the tells of a note whose sentence is gone.
  prune(path, text) {
    const entries = this.notes[path];
    if (!entries) return;
    const all = sentences(text);
    const standing = new Set();
    for (const span of new Set(entries.map((e) => e.span))) {
      for (let i = 0; span > 0 && i + span <= all.length; i++) {
        standing.add(hash(text.slice(all[i].from, all[i + span - 1].to).trim()));
      }
    }
    this.replace(path, entries.filter((e) => standing.has(e.sentence)));
  }

  // replace saves the entries of a note when they are fewer than before.
  replace(path, entries) {
    if (entries.length === this.notes[path].length) return;
    if (entries.length > 0) this.notes[path] = entries;
    else delete this.notes[path];
    this.save();
  }

  // rename moves the entries of a note, or of every note in a folder, to a new path.
  rename(from, to) {
    this.each(from, (path) => {
      this.notes[to + path.slice(from.length)] = this.notes[path];
      delete this.notes[path];
    });
  }

  // forget drops the entries of a deleted note or folder.
  forget(path) {
    this.each(path, (p) => delete this.notes[p]);
  }

  // each visits the saved paths at or below path, then saves.
  each(path, visit) {
    const hits = Object.keys(this.notes).filter((p) => p === path || p.startsWith(path + "/"));
    hits.forEach(visit);
    if (hits.length > 0) this.save();
  }

  // clear forgets every ignored tell in the vault.
  clear() {
    for (const path of Object.keys(this.notes)) delete this.notes[path];
    this.save();
  }

  // paths returns how many notes have ignored tells.
  paths() {
    return Object.keys(this.notes).length;
  }

  // count returns how many tells are ignored in the vault.
  count() {
    return Object.values(this.notes).reduce((n, entries) => n + entries.length, 0);
  }
}

module.exports = { Ignores, hash, sentences };
