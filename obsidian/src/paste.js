/* The offer to chop what was just pasted: a small button under the end of it, which goes away by itself.
   Nothing changes without a click or the command, and the keyboard stays in the note. */
"use strict";

const { StateEffect, StateField } = require("@codemirror/state");
const { ViewPlugin, showTooltip } = require("@codemirror/view");
const { plural } = require("./chop");

// PASTE is the name the editor gives to the change a paste makes, also for text from a web page that the
// app has turned into Markdown.
const PASTE = "input.paste";

// MIN_WORDS is how long a paste has to be to be looked at, and MIN_FIXES how many tells a chop must be
// able to fix in it.
const MIN_WORDS = 25;
const MIN_FIXES = 3;

// OFFER_MS is how long the offer stays up.
const OFFER_MS = 10000;

// EDGE is how many pixels stay free between the offer and the side of the note, where the strip and the
// scroll bar are.
const EDGE = 24;

// MODIFIERS are the keys that do nothing by themselves.
const MODIFIERS = new Set(["Alt", "AltGraph", "CapsLock", "Control", "Fn", "Meta", "Shift"]);

// setOffer shows the offer for the last paste, or takes it down with null.
const setOffer = StateEffect.define();

const NOTHING = { ranges: [], isOpen: false, offer: null };

// pasteField holds where the last paste stands, whether an offer for it is still welcome, and the offer
// on show. Whatever someone does next takes the offer down, and the place of the paste stays known.
const pasteField = StateField.define({
  create: () => NOTHING,
  update(paste, tr) {
    let next = paste;
    // The app may set the text of a note again as it was, a moment after a paste. That is no edit.
    const isEdited = tr.docChanged && !tr.newDoc.eq(tr.startState.doc);
    if (isEdited && tr.isUserEvent(PASTE)) {
      const ranges = [];
      tr.changes.iterChangedRanges((_a, _b, from, to) => from < to && ranges.push({ from, to }));
      next = { ranges, isOpen: ranges.length > 0, offer: null };
    } else if (isEdited && paste !== NOTHING) {
      const moved = paste.ranges.map(({ from, to }) => ({ from: tr.changes.mapPos(from, 1), to: tr.changes.mapPos(to, -1) }));
      next = { ranges: moved.filter((r) => r.from < r.to), isOpen: false, offer: null };
    } else if (paste.isOpen && !tr.startState.selection.eq(tr.newSelection)) next = { ...paste, isOpen: false, offer: null };
    for (const effect of tr.effects) {
      if (effect.is(setOffer) && next.isOpen) next = { ...next, isOpen: effect.value !== null, offer: effect.value };
    }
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
  // constructor takes the view and what counts the tells in ranges of it.
  constructor(view, look) {
    Object.assign(this, { view, look });
    this.timer = null;
    this.isGone = false;
    this.leave = (event) => this.left(event);
    this.page = null;
  }

  // update hears of a paste, and of an offer that is no longer open.
  update({ view, transactions }) {
    if (transactions.some((tr) => tr.docChanged && tr.isUserEvent(PASTE))) this.consider();
    else if (this.page && !view.state.field(pasteField).isOpen) this.rest();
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
    this.view.dispatch({ effects: setOffer.of(found) });
    this.timer = window.setTimeout(() => this.close(), OFFER_MS);
  }

  // left takes the offer down at a key or a click elsewhere. The key or the click does what it always does.
  left({ type, key, target }) {
    if (type === "keydown" ? MODIFIERS.has(key) : target.closest && target.closest(".slop-chop-offer")) return;
    this.close();
  }

  // close takes the offer down.
  close() {
    this.rest();
    this.view.dispatch({ effects: setOffer.of(null) });
  }

  // rest stops the clock and the listening.
  rest() {
    window.clearTimeout(this.timer);
    if (this.page) for (const name of ["keydown", "mousedown"]) this.page.removeEventListener(name, this.leave, true);
    this.page = null;
  }

  destroy() {
    this.isGone = true;
    this.rest();
  }
}

// fitted returns where the offer goes: under a place in the text, moved left as far as it takes to stay
// inside the note, since the pane cuts off what sticks out.
function fitted(view, dom, pos) {
  const at = view.coordsAtPos(pos);
  if (!at) return null;
  const box = view.scrollDOM.getBoundingClientRect();
  const left = Math.max(box.left, Math.min(at.left, box.right - EDGE - dom.offsetWidth));
  return { left, right: left, top: at.top, bottom: at.bottom };
}

// offerIn draws the offer. chop hears the view and the ranges of the paste.
function offerIn(view, { tells, fixes }, chop) {
  const dom = view.dom.ownerDocument.createElement("div");
  dom.className = "slop-chop-offer";
  dom.setAttribute("role", "status");
  const text = dom.ownerDocument.createElement("span");
  text.textContent = `${plural(tells, "tell")} in what you pasted.`;
  const button = dom.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "mod-cta";
  button.textContent = `Chop ${fixes}`;
  // The keyboard stays in the note.
  dom.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => {
    const ranges = lastPaste(view.state);
    view.dispatch({ effects: setOffer.of(null) });
    chop(view, ranges);
  });
  dom.append(text, button);
  return { dom, getCoords: (pos) => fitted(view, dom, pos) };
}

// pasteOffer returns the editor extension. look resolves with how many tells stand in ranges of a view and
// how many of them a chop fixes, or null when there is nothing to offer there. chop chops the ranges.
function pasteOffer({ look, chop }) {
  return [
    pasteField,
    ViewPlugin.define((view) => new Watch(view, look)),
    showTooltip.compute([pasteField], (state) => {
      const { offer, ranges } = state.field(pasteField);
      if (!offer) return null;
      return { pos: endOf(state.doc, ranges), above: false, create: (view) => offerIn(view, offer, chop) };
    }),
  ];
}

module.exports = { PASTE, fitted, lastPaste, pasteOffer };
