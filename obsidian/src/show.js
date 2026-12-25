/* The chop as it is seen in an editor: a tint while the engine plans, a strike through each old word,
   one beat where the new words take their place, and a green tint on them for a while. The text of the
   note is right from the first frame, and all of this only lies over it. */
"use strict";

const { StateEffect, StateField } = require("@codemirror/state");
const { BlockType, Decoration, EditorView, ViewPlugin, WidgetType } = require("@codemirror/view");
const { INVISIBLE } = require("./tell");

// A Pace is the timing of one act, in milliseconds. A strike takes sweep, two strikes start gap apart
// but all within most, the beat comes rest after the last one, and the green tint holds for stay.
const CHOP = { sweep: 160, gap: 80, most: 420, rest: 120, stay: 2500 };
const FIX = { sweep: 120, gap: 80, most: 440, rest: 40, stay: 1200 };

// GREEN_FADE_MS, BACK_MS, and DROP_MS are how long the tints take to fade: the green one, the one on
// words that came back, and the one of a chop that had nothing to do.
const GREEN_FADE_MS = 500;
const BACK_MS = 600;
const DROP_MS = 150;

// POINT_MS is how long a part of a note stays tinted when it is pointed out, and POINT_ROOM how many
// pixels are left above it.
const POINT_MS = 2000;
const POINT_ROOM = 40;

// setTint puts the orange tint on ranges, with the class that says how it goes away.
const setTint = StateEffect.define();

// setCovers lays the old words over the new ones, and tints the new words that get no cover.
const setCovers = StateEffect.define();

// land takes the covers off and tints what was under them.
const land = StateEffect.define();

// fadeFresh starts the fade of the green tint, and clear takes everything off.
const fadeFresh = StateEffect.define();
const clear = StateEffect.define();

const FRESH = Decoration.mark({ class: "slop-chop-fresh" });
const FADING = Decoration.mark({ class: "slop-chop-fresh is-leaving" });
const NOTHING = { tint: Decoration.none, covers: Decoration.none, fresh: Decoration.none };

// stays returns how many characters at the end of the old text are also at the end of the new one, in
// whole words. A cut gives the next word a capital, and that word is not going anywhere.
function stays(was, now) {
  const [a, b] = [was.toLowerCase(), now.toLowerCase()];
  let n = 0;
  while (n < Math.min(a.length, b.length) && a.at(-1 - n) === b.at(-1 - n)) n++;
  while (n > 0 && n < a.length && !/\s/.test(a.at(-1 - n))) n--;
  return n;
}

// Cover is the old text of one edit, with what goes of it struck through after a delay.
class Cover extends WidgetType {
  constructor({ was, kept, delay, sweep, underlined }) {
    super();
    Object.assign(this, { was, kept, delay, sweep, underlined });
  }

  eq(other) {
    return other.was === this.was && other.kept === this.kept && other.delay === this.delay;
  }

  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const cover = doc.createElement("span");
    cover.className = "slop-chop-cover";
    cover.setAttribute("aria-hidden", "true");
    const el = doc.createElement("span");
    el.className = `slop-chop-struck${this.underlined ? " slop-chop-mark can-fix" : ""}`;
    const end = this.was.length - this.kept;
    el.textContent = this.was.slice(0, end).trimEnd();
    el.style.animationDelay = `${this.delay}ms`;
    el.style.animationDuration = `${this.sweep}ms`;
    cover.append(el, this.was.slice(el.textContent.length));
    return cover;
  }

  // A click goes through to the note.
  ignoreEvent() {
    return false;
  }
}

// merged returns ranges in order, with the ones that share text made one, and empty ones left out.
function merged(ranges) {
  const out = [];
  for (const { from, to } of ranges.filter((r) => r.from < r.to).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else out.push({ from, to });
  }
  return out;
}

// painted returns ranges as decorations of one look.
function painted(ranges, look) {
  return Decoration.set(merged(ranges).map((r) => look.range(r.from, r.to)));
}

// rangesOf returns the ranges of a set of decorations.
function rangesOf(set) {
  const out = [];
  for (const at = set.iter(); at.value; at.next()) out.push({ from: at.from, to: at.to });
  return out;
}

// landed returns the show with its covers gone and the words under them tinted.
function landed(show) {
  if (show.covers.size === 0) return show;
  return { tint: Decoration.none, covers: Decoration.none, fresh: painted([...rangesOf(show.fresh), ...rangesOf(show.covers)], FRESH) };
}

// interrupts reports whether someone typed, undid something, or moved the cursor.
function interrupts(tr) {
  return tr.docChanged || !tr.startState.selection.eq(tr.newSelection);
}

// covering returns the decoration that lays a cover over its new text, or puts it where text was cut.
function covering(cover) {
  const widget = new Cover(cover);
  if (cover.from === cover.to) return Decoration.widget({ widget, side: 1 }).range(cover.from);
  return Decoration.replace({ widget }).range(cover.from, cover.to);
}

// showField holds what is laid over a view. It lands by itself when the show is interrupted, so the
// new words are there in the same frame as the key that was pressed.
const showField = StateField.define({
  create: () => NOTHING,
  update(show, tr) {
    let next = show;
    if (tr.docChanged && show !== NOTHING) {
      next = { tint: show.tint.map(tr.changes), covers: show.covers.map(tr.changes), fresh: show.fresh.map(tr.changes) };
    }
    if (next.covers.size > 0 && interrupts(tr)) next = landed(next);
    if (next !== NOTHING && tr.isUserEvent("undo")) next = NOTHING;
    for (const effect of tr.effects) {
      if (effect.is(setTint)) {
        const { ranges, look } = effect.value;
        next = { ...landed(next), tint: painted(ranges, Decoration.mark({ class: `slop-chop-tint ${look}` })) };
      } else if (effect.is(setCovers)) {
        const { covers, bare } = effect.value;
        const { fresh } = landed(next);
        next = {
          tint: Decoration.none,
          covers: Decoration.set(covers.map(covering), true),
          fresh: painted([...rangesOf(fresh), ...bare], FRESH),
        };
      } else if (effect.is(land)) next = landed(next);
      else if (effect.is(fadeFresh)) next = { ...next, fresh: painted(rangesOf(next.fresh), FADING) };
      else if (effect.is(clear)) next = NOTHING;
    }
    return next;
  },
  provide: (field) => ["tint", "fresh", "covers"].map((part) => EditorView.decorations.from(field, (show) => show[part])),
});

// canShow reports whether a view can hold a show.
function canShow(view) {
  return Boolean(view && view.state && view.state.field(showField, false));
}

// covered reports whether old words still lie over the new ones, so the beat has not come.
function covered(state) {
  const show = state.field(showField, false);
  return Boolean(show) && show.covers.size > 0;
}

// timing returns when each of n strikes starts and when the beat comes after them.
function timing(n, { sweep, gap, most, rest }) {
  if (n === 0) return { delays: [], beat: 0 };
  const step = n > 1 ? Math.min(gap, most / (n - 1)) : 0;
  return { delays: Array.from({ length: n }, (_, i) => Math.round(i * step)), beat: Math.round((n - 1) * step) + sweep + rest };
}

// plain reports whether the old and the new text of an edit can be shown one over the other.
function plain(was, now) {
  if (was.includes("\n") || now.includes("\n")) return false;
  return [was, now].every((text) => text === "" || (text.trim() !== "" && !INVISIBLE.test(text)));
}

// landing returns where the new text of each change will stand once they are all made.
function landing(view, changes) {
  let shift = 0;
  return changes.map(({ from, to, insert }) => {
    const { length } = view.state.toText(insert);
    const range = { from: from + shift, to: from + shift + length };
    shift += length - (to - from);
    return range;
  });
}

// windowOf returns the top and the bottom of the part of a view that can be seen.
function windowOf(view) {
  const { top, bottom } = view.scrollDOM.getBoundingClientRect();
  return { top, bottom: Math.min(bottom, view.dom.ownerDocument.defaultView.innerHeight) };
}

// whereabouts returns where changes are when none of them can be seen now: "above", "below", or
// "both". It returns null when any can, and a place with no text of its own, as in a table drawn by the
// app, counts as seen.
function whereabouts(view, changes) {
  const box = windowOf(view);
  const side = (pos) => {
    if (pos < view.viewport.from) return "above";
    if (pos > view.viewport.to) return "below";
    const at = view.coordsAtPos(pos, 1);
    if (!at) return null;
    return at.bottom <= box.top ? "above" : at.top >= box.bottom ? "below" : null;
  };
  let where = null;
  for (const { from, to } of changes) {
    const start = side(from);
    if (start === null || side(to) !== start) return null;
    where = where === null || where === start ? start : "both";
  }
  return where;
}

// onScreen returns a function that reports whether the text at a place can be seen now. A table drawn
// by the app has no text of its own there.
function onScreen(view) {
  const box = windowOf(view);
  return (pos) => {
    if (pos < view.viewport.from || pos > view.viewport.to) return false;
    const block = view.lineBlockAt(pos);
    const parts = Array.isArray(block.type) ? block.type : [block];
    if (!parts.some((p) => p.type === BlockType.Text && p.from <= pos && p.to >= pos)) return false;
    const at = view.coordsAtPos(pos, 1);
    return Boolean(at) && at.bottom > box.top && at.top < box.bottom;
  };
}

// Act is one chop or fix on its way to the beat.
class Act {
  // constructor takes the stage, the view, when the beat comes, and how long the green tint stays.
  constructor(stage, view, beat, stay, effects) {
    Object.assign(this, { stage, view, beat, stay, effects });
    this.timer = null;
    this.done = null;
  }

  // start runs the clock, once the edits are in the note. done hears how the act ended: "beat",
  // "cut" when someone went on working before that, or "undone".
  start(done = () => {}) {
    this.done = done;
    if (this.beat === 0) this.end("beat");
    else this.timer = window.setTimeout(() => this.end("beat"), this.beat);
  }

  // end brings the beat. The field has landed by itself when the view says the act was interrupted.
  end(how, tell = true) {
    if (this.stage.act !== this) return;
    this.stage.act = null;
    window.clearTimeout(this.timer);
    if (tell && this.beat > 0) this.view.dispatch({ effects: land.of(null) });
    if (how !== "undone") this.stage.settle(this.view, this.stay);
    if (this.done) this.done(how);
  }
}

// Stage runs the show in every editor, one act at a time.
class Stage {
  // constructor takes what says whether motion is wanted in a window.
  constructor(moves) {
    this.moves = moves;
    this.act = null;
    this.timers = new Map();
    this.extension = [
      showField,
      ViewPlugin.define((view) => ({
        update: (update) => this.watch(update),
        destroy: () => this.gone(view),
      })),
    ];
  }

  // movesIn reports whether the window of a view shows motion.
  movesIn(view) {
    return this.moves(view.dom.ownerDocument.defaultView);
  }

  // watch hears of an act that was interrupted.
  watch({ view, startState, state }) {
    const { act } = this;
    if (!act || act.view !== view || !act.done) return;
    if (startState.field(showField).covers.size === 0 || state.field(showField).covers.size > 0) return;
    act.end(state.field(showField) === NOTHING ? "undone" : "cut", false);
  }

  // wind tints the ranges that are about to be chopped.
  wind(view, ranges) {
    this.finish();
    if (canShow(view)) this.lay(view, setTint.of({ ranges, look: "" }));
  }

  // point scrolls to a stretch of a note and tints it for a moment. The note may have become shorter
  // since the stretch was found.
  point(view, start, end) {
    this.finish();
    const { length } = view.state.doc;
    const [from, to] = [Math.min(start, length), Math.min(end, length)];
    view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "start", yMargin: POINT_ROOM }) });
    if (canShow(view)) this.lay(view, setTint.of({ ranges: [{ from, to }], look: "" }), POINT_MS);
  }

  // drop fades the tint of a chop that changed nothing.
  drop(view) {
    if (!canShow(view)) return;
    const ranges = rangesOf(view.state.field(showField).tint);
    if (ranges.length === 0) return;
    if (!this.movesIn(view)) this.lay(view, clear.of(null));
    else this.lay(view, setTint.of({ ranges, look: "is-dropped" }), DROP_MS);
  }

  // strike readies an act for changes that are about to be made in a view. Its effects belong in the
  // same transaction. marked reports whether a place is underlined.
  strike(view, changes, pace, marked = () => false) {
    this.finish();
    this.stop(view);
    const { doc } = view.state;
    const seen = this.movesIn(view) ? onScreen(view) : () => false;
    const covers = [];
    const bare = [];
    let shift = 0;
    for (const { from, to, insert } of changes) {
      const was = doc.sliceString(from, to);
      const { length } = view.state.toText(insert);
      const now = { from: from + shift, to: from + shift + length };
      if (plain(was, insert) && seen(from)) covers.push({ ...now, was, kept: stays(was, insert), underlined: marked(from, to) });
      else if (insert.trim() !== "") bare.push(now);
      shift += length - (to - from);
    }
    const struck = covers.filter((c) => c.was !== "");
    const { delays, beat } = timing(struck.length, pace);
    struck.forEach((c, i) => Object.assign(c, { delay: delays[i], sweep: pace.sweep }));
    // With nothing to strike, an insert has nothing to wait for.
    const effect = beat > 0 ? { covers, bare } : { covers: [], bare: [...covers, ...bare] };
    this.act = new Act(this, view, beat, pace.stay, setCovers.of(effect));
    return this.act;
  }

  // back returns the effect that tints words as they come back, or none.
  back(view, changes) {
    this.finish();
    if (!canShow(view)) return [];
    this.after(view, BACK_MS, clear.of(null));
    return [clear.of(null), setTint.of({ ranges: landing(view, changes), look: this.movesIn(view) ? "is-back" : "" })];
  }

  // freshen returns the effect that gives new words the green tint and strikes nothing, or none.
  freshen(view, changes) {
    this.finish();
    if (!canShow(view)) return [];
    this.settle(view, CHOP.stay);
    return [setCovers.of({ covers: [], bare: landing(view, changes).filter((_, i) => changes[i].insert.trim() !== "") })];
  }

  // settle takes the green tint off again after a while.
  settle(view, stay) {
    if (!this.movesIn(view)) {
      this.after(view, stay, clear.of(null));
      return;
    }
    this.after(view, stay, fadeFresh.of(null), () => this.after(view, GREEN_FADE_MS, clear.of(null)));
  }

  // lay puts one effect on a view, and with ms takes everything off again after it.
  lay(view, effect, ms = 0) {
    this.stop(view);
    view.dispatch({ effects: effect });
    if (ms > 0) this.after(view, ms, clear.of(null));
  }

  // after runs an effect on a view later, in place of what was planned for it.
  after(view, ms, effect, then = () => {}) {
    this.stop(view);
    const run = () => {
      this.timers.delete(view);
      view.dispatch({ effects: effect });
      then();
    };
    this.timers.set(view, window.setTimeout(run, ms));
  }

  // stop cancels what is planned for a view.
  stop(view) {
    window.clearTimeout(this.timers.get(view));
    this.timers.delete(view);
  }

  // finish brings the beat of the act under way at once.
  finish() {
    if (this.act) this.act.end("cut");
  }

  // leave finishes the act when another note comes to the front.
  leave(view) {
    if (this.act && this.act.view !== view) this.finish();
  }

  // gone hears that a view was closed, or that the plugin is being turned off. There is nothing left to
  // see, so the act ends without a word.
  gone(view) {
    if (this.act && this.act.view === view) this.act.end("undone", false);
    this.stop(view);
  }

  // close takes everything off, for a plugin that is shutting down.
  close() {
    const views = new Set(this.timers.keys());
    if (this.act) views.add(this.act.view);
    if (this.act) window.clearTimeout(this.act.timer);
    this.act = null;
    for (const view of views) this.lay(view, clear.of(null));
  }
}

module.exports = { CHOP, FIX, Stage, canShow, covered, showField, timing, whereabouts };
