/* One chop, as data: the text before it, the edits it made, and which of them still stand. It
   holds no Obsidian state. All positions are UTF-16 indexes, as JavaScript and the editor count. */
"use strict";

// CONTEXT is about how many characters of the note a change is shown with on each side.
const CONTEXT = 32;

// isTell reports whether a finding is a tell rather than quiet cleanup. Spelling carries no
// score, but someone who picked a dialect asked to hear about it.
function isTell(finding) {
  return finding.weight > 0 || finding.rule === "spelling";
}

// canFix reports whether a chop may fix the finding. Headings are left to the writer.
function canFix(finding) {
  return finding.replacement !== undefined && !finding.heading;
}

// applyChanges returns text with changes applied. They are in order and do not overlap.
function applyChanges(text, changes) {
  let out = "";
  let last = 0;
  for (const c of changes) {
    out += text.slice(last, c.from) + c.insert;
    last = c.to;
  }
  return out + text.slice(last);
}

// within reports whether an edit lies wholly inside one of the ranges.
function within(ranges, edit) {
  return ranges.some((r) => edit.start >= r.from && edit.end <= r.to);
}

// touches reports whether an edit changed any of the text a finding marks.
function touches(edit, finding) {
  if (edit.start === edit.end) return edit.start >= finding.start && edit.start <= finding.end;
  return edit.start < finding.end && edit.end > finding.start;
}

// plural returns "1 tell" or "3 tells".
function plural(n, one, many = one + "s") {
  return `${n} ${n === 1 ? one : many}`;
}

// needYou says how many tells are left for the writer, or nothing when there are none.
function needYou(n) {
  if (n === 0) return "";
  return n === 1 ? "1 needs you." : `${n} need you.`;
}

// Chop is a set of edits to one text, each of which can be put back.
class Chop {
  constructor(before, edits) {
    this.before = before;
    this.edits = edits;
    this.standing = edits.map(() => true);
  }

  // changes returns the standing edits as changes to the text before the chop.
  changes() {
    return this.edits
      .filter((_, i) => this.standing[i])
      .map((e) => ({ from: e.start, to: e.end, insert: e.text }));
  }

  // text returns the note as the chop left it.
  text() {
    return applyChanges(this.before, this.changes());
  }

  // reversal returns the changes that take the standing edits at the given indexes out of text().
  // With no indexes it takes out all of them.
  reversal(...indexes) {
    const out = [];
    let shift = 0;
    this.edits.forEach((e, i) => {
      if (!this.standing[i]) return;
      const from = e.start + shift;
      if (indexes.length === 0 || indexes.includes(i)) {
        out.push({ from, to: from + e.text.length, insert: this.before.slice(e.start, e.end) });
      }
      shift += e.text.length - (e.end - e.start);
    });
    return out;
  }

  // putBack marks edits as taken out. With no indexes it marks all of them.
  putBack(...indexes) {
    const all = indexes.length === 0;
    this.standing = this.standing.map((on, i) => on && !(all || indexes.includes(i)));
  }

  // after maps a range of the text before the chop to where it sits in text(). The edits must
  // not cross its ends.
  after({ from, to }) {
    let start = from;
    let end = to;
    this.edits.forEach((e, i) => {
      if (!this.standing[i]) return;
      const shift = e.text.length - (e.end - e.start);
      if (e.end <= from && e.start < from) start += shift;
      if (e.end <= to) end += shift;
    });
    return { from: start, to: end };
  }

  // describe returns each edit with a few words of the note on both sides.
  describe() {
    return this.edits.map((e, i) => ({
      was: this.before.slice(e.start, e.end),
      now: e.text,
      left: contextBefore(this.before, e.start),
      right: contextAfter(this.before, e.end),
      standing: this.standing[i],
    }));
  }

  // fixed counts the tells the chop changed.
  fixed(findings) {
    return findings.filter((f) => isTell(f) && canFix(f) && this.edits.some((e) => touches(e, f))).length;
  }
}

// contextBefore returns the words on the same line before at, about most characters of them.
function contextBefore(text, at, most = CONTEXT) {
  if (at === 0) return "";
  const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
  if (line.length <= most) return line;
  const cut = line.slice(-most);
  const space = cut.search(/\s/);
  return "…" + (space < 0 ? cut.replace(/^[\uDC00-\uDFFF]/, "") : cut.slice(space + 1));
}

// contextAfter returns the words on the same line after at, about most characters of them.
function contextAfter(text, at, most = CONTEXT) {
  const end = text.indexOf("\n", at);
  const line = text.slice(at, end < 0 ? text.length : end);
  if (line.length <= most) return line;
  const cut = line.slice(0, most);
  const space = cut.search(/\s\S*$/);
  return (space < 0 ? cut.replace(/[\uD800-\uDBFF]$/, "") : cut.slice(0, space)) + "…";
}

// summary says what a chop did. The score is left out unless it fell.
function summary({ fixed, changed, left, before, after }) {
  const parts = [fixed > 0 ? `Chopped ${plural(fixed, "tell")}.` : `Tidied ${plural(changed, "spot")}.`];
  if (after < before) parts.push(`Slop ${before} → ${after}.`);
  if (left > 0) parts.push(needYou(left));
  return parts.join(" ");
}

module.exports = {
  Chop, applyChanges, canFix, contextAfter, contextBefore, isTell, needYou, plural, summary, touches, within,
};
