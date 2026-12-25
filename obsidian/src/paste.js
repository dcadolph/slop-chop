/* The offer to chop what was just pasted: when there is one, and what takes it away. Nothing changes
   without a click or the command, and the keyboard stays in the note. */
"use strict";

const { StateEffect, StateField } = require("@codemirror/state");
const { ViewPlugin } = require("@codemirror/view");
const { Offer } = require("./offer");

// PASTE is the name the editor gives to the change a paste makes, also for text from a web page that the
// app has turned into Markdown.
const PASTE = "input.paste";

// MIN_WORDS is how long a paste has to be to be looked at, and MIN_FIXES how many tells a chop must be
// able to fix in it.
const MIN_WORDS = 25;
const MIN_FIXES = 3;

// MODIFIERS are the keys that do nothing by themselves.
const MODIFIERS = new Set(["Alt", "AltGraph", "CapsLock", "Control", "Fn", "Meta", "Shift"]);

// closeOffer says that no offer for the last paste is welcome anymore.
const closeOffer = StateEffect.define();

const NOTHING = { ranges: [], isOpen: false };

// pasteField holds where the last paste stands, and whether an offer for it is still welcome.
// Whatever someone does next takes the offer down, and the place of the paste stays known.
const pasteField = StateField.define({
  create: () => NOTHING,
  update(paste, tr) {
    let next = paste;
    // The app may set the text of a note again as it was, a moment after a paste. That is no edit.
    const isEdited = tr.docChanged && !tr.newDoc.eq(tr.startState.doc);
    if (isEdited && tr.isUserEvent(PASTE)) {
      const ranges = [];
      tr.changes.iterChangedRanges((_a, _b, from, to) => from < to && ranges.push({ from, to }));
      next = { ranges, isOpen: ranges.length > 0 };
    } else if (isEdited && paste !== NOTHING) {
      const moved = paste.ranges.map(({ from, to }) => ({ from: tr.changes.mapPos(from, 1), to: tr.changes.mapPos(to, -1) }));
      next = { ranges: moved.filter((r) => r.from < r.to), isOpen: false };
    } else if (paste.isOpen && !tr.startState.selection.eq(tr.newSelection)) next = { ...paste, isOpen: false };
    if (next.isOpen && tr.effects.some((e) => e.is(closeOffer))) next = { ...next, isOpen: false };
    return next;
  },
});

// lastPaste returns where the last paste stands in an editor, or nothing when it is gone.
function lastPaste(state) {
  const paste = state.field(pasteField, false);
  return paste ? paste.ranges : [];
}

// wordsIn counts the words in ranges of a text.
function wordsIn(doc, ranges) {
  return ranges.reduce((n, { from, to }) => n + (doc.sliceString(from, to).match(/\S+/g) || []).length, 0);
}

// endOf returns where the last words of a paste end, since many a paste ends in empty lines.
function endOf(doc, ranges) {
  const { from, to } = ranges.at(-1);
  return from + doc.sliceString(from, to).trimEnd().length;
}

// Watch looks at each paste in a view and shows the offer.
class Watch {
  // constructor takes the view, what counts the tells in ranges of it, and what chops them.
  constructor(view, look, chop) {
    Object.assign(this, { view, look, chop });
    this.offer = null;
    this.isGone = false;
    this.leave = (event) => this.left(event);
    this.page = null;
  }

  // update hears of a paste, of an offer that is no longer open, and of a new layout.
  update({ view, transactions, geometryChanged }) {
    if (transactions.some((tr) => tr.docChanged && tr.isUserEvent(PASTE))) this.consider();
    else if (this.page && !view.state.field(pasteField).isOpen) this.rest();
    else if (this.offer && geometryChanged) this.offer.place();
  }

  // consider counts what can be fixed in the last paste and offers to do it.
  async consider() {
    this.rest();
    const { state } = this.view;
    const { ranges, isOpen } = state.field(pasteField);
    if (!isOpen || wordsIn(state.doc, ranges) < MIN_WORDS) return;
    this.page = this.view.dom.ownerDocument;
    for (const name of ["keydown", "mousedown"]) this.page.addEventListener(name, this.leave, true);
    const found = await this.look(this.view, ranges).catch(() => null);
    const now = this.isGone ? NOTHING : this.view.state.field(pasteField);
    if (!now.isOpen || now.ranges !== ranges) return;
    if (!found || found.fixes < MIN_FIXES) {
      this.close();
      return;
    }
    this.offer = new Offer(this.view, found, {
      end: () => endOf(this.view.state.doc, lastPaste(this.view.state)),
      take: () => this.take(),
      close: () => this.close(),
    });
  }

  // take chops the paste, all of it, also the part that is out of sight.
  take() {
    const ranges = lastPaste(this.view.state);
    this.close();
    this.chop(this.view, ranges);
  }

  // left takes the offer down at a key or a click elsewhere. The key or the click does what it always does.
  left({ type, key, target }) {
    if (type === "keydown" ? MODIFIERS.has(key) : target.closest && target.closest(".slop-chop-offer")) return;
    this.close();
  }

  // close takes the offer down.
  close() {
    this.rest();
    this.view.dispatch({ effects: closeOffer.of(null) });
  }

  // rest takes the button off the page and stops the listening.
  rest() {
    if (this.offer) this.offer.remove();
    this.offer = null;
    if (this.page) for (const name of ["keydown", "mousedown"]) this.page.removeEventListener(name, this.leave, true);
    this.page = null;
  }

  destroy() {
    this.isGone = true;
    this.rest();
  }
}

// pasteOffer returns the editor extension. look resolves with how many tells stand in ranges of a view and
// how many of them a chop fixes, or null when there is nothing to offer there. chop chops the ranges.
function pasteOffer({ look, chop }) {
  return [pasteField, ViewPlugin.define((view) => new Watch(view, look, chop))];
}

module.exports = { PASTE, lastPaste, pasteOffer };
