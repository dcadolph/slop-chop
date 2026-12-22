/* The marks in the editor and the popover on them, as CodeMirror extensions. The state holds every
   tell of the note and moves them with the text. What a button does is up to the actions passed in. */
"use strict";

const { Prec, StateEffect, StateField } = require("@codemirror/state");
const { Decoration, EditorView, ViewPlugin, keymap, showTooltip } = require("@codemirror/view");
const { USER_EVENT } = require("./note");
const { buildPopover } = require("./popover");
const { isMarked, swap } = require("./tell");

// HOVER_MS is how long the pointer rests on a mark before the popover opens, and LEAVE_MS how long
// it may be off both before the popover closes.
const HOVER_MS = 300;
const LEAVE_MS = 250;

// A mark of more than MANY_WORDS words has only its first FEW_WORDS underlined.
const MANY_WORDS = 6;
const FEW_WORDS = 4;

// setTells replaces the tells, in one range of the note or in all of it.
const setTells = StateEffect.define();

// setTint names the tell whose whole span is tinted, or null.
const setTint = StateEffect.define();

// setOpen opens the popover on a tell, or closes it with null.
const setOpen = StateEffect.define();

let lastId = 0;

// newTell turns a finding of the text as it stands into a tell.
function newTell(finding) {
  const { match } = swap(finding);
  return { id: ++lastId, from: finding.start, to: finding.start + match.length, text: match, finding, held: false };
}

// letter reports whether a character can be part of a word.
function letter(char) {
  return /[\p{L}\p{N}_]/u.test(char);
}

// joined reports whether the text runs on across pos, so a match there is part of a longer word.
function joined(doc, pos) {
  return pos > 0 && pos < doc.length && letter(doc.sliceString(pos - 1, pos)) && letter(doc.sliceString(pos, pos + 1));
}

// moved returns the tells after a change to the text. One whose text was edited is gone.
function moved(tells, changes, doc) {
  const out = [];
  for (const tell of tells) {
    const from = changes.mapPos(tell.from, 1);
    const to = changes.mapPos(tell.to, -1);
    if (changes.touchesRange(tell.from, tell.to)) {
      if (to - from !== tell.text.length || doc.sliceString(from, to) !== tell.text) continue;
      if (joined(doc, from) || joined(doc, to)) continue;
    }
    out.push(from === tell.from && to === tell.to ? tell : { ...tell, from, to });
  }
  return out;
}

// cursorWord returns the word that holds the cursor, or null.
function cursorWord(state) {
  const { main } = state.selection;
  return main.empty ? state.wordAt(main.head) : null;
}

// overlaps reports whether two ranges share text.
function overlaps(a, b) {
  return a.from < b.to && a.to > b.from;
}

// release shows the tells that were held back once the cursor has left their word.
function release(tells, state) {
  if (!tells.some((t) => t.held)) return tells;
  const word = cursorWord(state);
  return tells.map((t) => (t.held && !(word && overlaps(t, word)) ? { ...t, held: false } : t));
}

// placed returns the tells after a check. A new one on the word being typed is held back, and one
// already on show stays on show.
function placed(tells, { findings, range, typing }, state) {
  const kept = range ? tells.filter((t) => t.from < range.start || t.to > range.end) : [];
  const word = typing ? cursorWord(state) : null;
  const fresh = findings.filter(isMarked).map((finding) => {
    const tell = newTell(finding);
    const old = tells.find((t) => t.from === tell.from && t.to === tell.to && t.finding.rule === finding.rule);
    if (old) return { ...tell, id: old.id, held: old.held };
    return { ...tell, held: Boolean(word && overlaps(tell, word)) };
  });
  return [...kept, ...fresh].sort((a, b) => a.from - b.from || a.to - b.to);
}

// tellsField holds every tell of the note, in order.
const tellsField = StateField.define({
  create: () => [],
  update(tells, tr) {
    let next = tr.docChanged && tells.length > 0 ? moved(tells, tr.changes, tr.state.doc) : tells;
    for (const effect of tr.effects) if (effect.is(setTells)) next = placed(next, effect.value, tr.state);
    return tr.docChanged || tr.selection ? release(next, tr.state) : next;
  },
});

// visible returns the tells that get a mark. Where they overlap, the smallest has it.
function visible(tells) {
  const out = [];
  for (const tell of tells.filter((t) => !t.held).sort((a, b) => a.to - a.from - (b.to - b.from))) {
    if (!out.some((t) => overlaps(t, tell))) out.push(tell);
  }
  return out.sort((a, b) => a.from - b.from);
}

// underlined returns how much of a tell's text has the line under it.
function underlined(text) {
  const words = text.trim().split(/\s+/).length;
  if (words <= MANY_WORDS && !text.includes("\n")) return text.length;
  const [line] = text.split("\n", 1);
  const head = new RegExp(`^\\s*(?:\\S+\\s+){0,${FEW_WORDS - 1}}\\S+`).exec(line);
  return head ? head[0].length : text.length;
}

// markOf returns the underline of a tell.
function markOf(tell) {
  const look = tell.finding.replacement === undefined ? "needs-you" : "can-fix";
  return Decoration.mark({ class: `slop-chop-mark ${look}`, attributes: { "data-slop-chop": String(tell.id) } });
}

const TINT = Decoration.mark({ class: "slop-chop-tint" });

// marksField holds the underlines, built again only when the tells change.
const marksField = StateField.define({
  create: (state) => underlines(state.field(tellsField)),
  update: (marks, tr) =>
    tr.startState.field(tellsField, false) === tr.state.field(tellsField) ? marks : underlines(tr.state.field(tellsField)),
  provide: (field) => EditorView.decorations.from(field),
});

// underlines returns the decorations for tells.
function underlines(tells) {
  return Decoration.set(visible(tells).map((t) => markOf(t).range(t.from, t.from + underlined(t.text))));
}

// tintField holds the id of the tinted tell.
const tintField = StateField.define({
  create: () => null,
  update: (id, tr) => tr.effects.reduce((was, e) => (e.is(setTint) ? e.value : was), id),
  provide: (field) =>
    EditorView.decorations.compute([field, tellsField], (state) => {
      const tell = tellById(state, state.field(field));
      return tell ? Decoration.set([TINT.range(tell.from, tell.to)]) : Decoration.none;
    }),
});

// openField holds which tell the popover is on, and whether it was asked for by name rather than
// by the pointer. Any edit closes it.
const openField = StateField.define({
  create: () => null,
  update(open, tr) {
    let next = tr.docChanged ? null : open;
    for (const effect of tr.effects) if (effect.is(setOpen)) next = effect.value;
    return next && tellById(tr.state, next.id) ? next : null;
  },
});

// tellById returns the tell with an id, or undefined.
function tellById(state, id) {
  return id === null ? undefined : state.field(tellsField).find((t) => t.id === id);
}

// tellsAt returns a tell and the others that share its text, smallest first.
function tellsAt(state, tell) {
  const others = state.field(tellsField).filter((t) => t !== tell && overlaps(t, tell));
  return [tell, ...others.sort((a, b) => a.to - a.from - (b.to - b.from))];
}

// tellAtCursor returns the smallest tell that touches the cursor, or null.
function tellAtCursor(state) {
  const at = state.selection.main.head;
  const hits = (state.field(tellsField, false) || []).filter((t) => t.from <= at && t.to >= at);
  return hits.sort((a, b) => a.to - a.from - (b.to - b.from))[0] || null;
}

// showFindings puts the findings of a check into a view. The view must hold the text they came from.
function showFindings(view, findings, range = null) {
  view.dispatch({ effects: setTells.of({ findings, range, typing: view.hasFocus }) });
}

// clearTells takes every mark out of a view.
function clearTells(view) {
  showFindings(view, []);
}

// openTell opens the popover on a tell and moves the keyboard into it.
function openTell(view, tell) {
  view.dispatch({ effects: [setOpen.of({ id: tell.id, asked: true, focus: true }), setTint.of(tell.id)] });
}

// closeTell closes the popover. With focus the keyboard goes back to the note.
function closeTell(view, focus = false) {
  view.dispatch({ effects: [setOpen.of(null), setTint.of(null)] });
  if (focus) view.focus();
}

// fixTell fixes one tell as one step and reports whether it did. When the words right around the
// match have changed, only the match itself is swapped.
function fixTell(view, tell) {
  const { doc, readOnly } = view.state;
  const { finding } = tell;
  if (readOnly || finding.replacement === undefined) return false;
  const tries = [{ start: finding.start, was: finding.match, text: finding.replacement }];
  if (finding.patch) tries.unshift(finding.patch);
  for (const { start, was, text } of tries) {
    const from = tell.from + start - finding.start;
    if (from < 0 || doc.sliceString(from, from + was.length) !== was) continue;
    view.dispatch({ changes: { from, to: from + was.length, insert: text }, userEvent: USER_EVENT });
    return true;
  }
  return false;
}

// nextTell moves the cursor to the next tell, or the one before it, going around at the ends.
function nextTell(view, step) {
  const tells = visible(view.state.field(tellsField, false) || []);
  if (tells.length === 0) return false;
  const at = view.state.selection.main.head;
  const next =
    step > 0 ? tells.find((t) => t.from > at) || tells[0] : tells.findLast((t) => t.from < at) || tells.at(-1);
  view.dispatch({ selection: { anchor: next.from }, effects: EditorView.scrollIntoView(next.from, { y: "center" }) });
  view.focus();
  return true;
}

// Pointer opens the popover under a resting pointer and closes it once the pointer has left.
class Pointer {
  constructor(view) {
    this.view = view;
    this.over = null;
    this.timer = null;
  }

  // move hears which tell the pointer is on, or null when it is on none and not in the popover.
  move(id, buttons = 0) {
    if (id === this.over) return;
    this.over = id;
    clearTimeout(this.timer);
    const open = this.view.state.field(openField);
    if (open && open.asked) return;
    if (id === null) {
      if (open) this.timer = setTimeout(() => closeTell(this.view), LEAVE_MS);
      else this.view.dispatch({ effects: setTint.of(null) });
      return;
    }
    // A pressed button means a selection is being made.
    if (buttons || (open && open.id === id)) return;
    this.view.dispatch({ effects: setTint.of(id) });
    this.timer = setTimeout(() => this.view.dispatch({ effects: setOpen.of({ id }) }), HOVER_MS);
  }

  // stay keeps the popover open while the pointer is in it.
  stay() {
    clearTimeout(this.timer);
    const open = this.view.state.field(openField);
    this.over = open ? open.id : null;
  }

  destroy() {
    clearTimeout(this.timer);
  }
}

// idUnder returns the id of the tell whose mark holds a page element, or null.
function idUnder(target) {
  const mark = target && target.closest ? target.closest("[data-slop-chop]") : null;
  return mark ? Number(mark.dataset.slopChop) : null;
}

const pointer = ViewPlugin.fromClass(Pointer, {
  eventHandlers: {
    mousemove(event) {
      if (!inPopover(event.target)) this.move(idUnder(event.target), event.buttons);
    },
    mouseleave() {
      this.move(null);
    },
    // A finger has no hover, so a tap opens the popover.
    pointerup(event, view) {
      if (event.pointerType === "mouse") return;
      const id = idUnder(event.target);
      if (id !== null) view.dispatch({ effects: [setOpen.of({ id, asked: true }), setTint.of(id)] });
    },
    mousedown(event, view) {
      const open = view.state.field(openField);
      if (open && !inPopover(event.target) && idUnder(event.target) !== open.id) closeTell(view);
    },
  },
});

// inPopover reports whether a page element is part of the popover.
function inPopover(target) {
  return Boolean(target && target.closest && target.closest(".slop-chop-popover"));
}

// popover shows the open tell. actions says what its buttons do.
function popover(actions) {
  return showTooltip.compute([openField], (state) => {
    const open = state.field(openField);
    const tell = open && tellById(state, open.id);
    if (!tell) return null;
    return {
      pos: tell.from,
      end: tell.to,
      above: false,
      create(view) {
        const dom = buildPopover(view, tellsAt(view.state, tell), actions, () => closeTell(view, true));
        dom.addEventListener("mouseenter", () => view.plugin(pointer)?.stay());
        dom.addEventListener("mouseleave", () => view.plugin(pointer)?.move(null));
        return { dom, mount: () => open.focus && dom.querySelector("button")?.focus() };
      },
    };
  });
}

// tracking keeps the tells of a view, and has live check it. It draws nothing.
function tracking(live, always = false) {
  return [
    tellsField,
    ViewPlugin.define(
      (view) => {
        live.add(view, always);
        return {
          update(update) {
            if (!update.docChanged) return;
            const ours = update.transactions.some((tr) => tr.isUserEvent(USER_EVENT));
            live.changed(update.view, update.changes, !ours);
          },
          destroy: () => live.remove(view),
        };
      },
    ),
  ];
}

// drawing shows the marks and the popover.
function drawing(actions) {
  return [
    marksField,
    tintField,
    openField,
    pointer,
    popover(actions),
    Prec.highest(
      keymap.of([
        {
          key: "Escape",
          run(view) {
            if (!view.state.field(openField)) return false;
            closeTell(view, true);
            return true;
          },
        },
      ]),
    ),
  ];
}

module.exports = {
  clearTells, closeTell, drawing, fixTell, nextTell, openTell, showFindings, tellAtCursor, tellsField, tracking,
};
