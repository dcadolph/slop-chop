/* The heat strip: marks in a column beside the scroll bar that say where in the note the tells are. A
   note that fits in the window has each mark beside its own line, and a longer one has the whole of it
   scaled to the height of the window. */
"use strict";

const { ViewPlugin } = require("@codemirror/view");
const { goTo, tellById, tellsField, visible } = require("./marks");
const { USER_EVENT } = require("./note");
const { covered } = require("./show");
const { clip } = require("./tell");

// ROW is the height of a row of the strip and WIDTH the width of the widest mark, in pixels.
const ROW = 4;
const WIDTH = 14;

// REACH is the least height that takes a click, in pixels, where the next mark leaves room for it.
const REACH = 8;

// FLOATING is how far the strip keeps from the edge where the scroll bar lies over the page.
const FLOATING = 12;

// STEPS is how many strengths a mark has. A row with more tells than that looks no stronger.
const STEPS = 3;

// SHRINK_MS is how long the mark of what was fixed takes to go.
const SHRINK_MS = 200;

// PHRASES is how many phrases the label of a mark names, each cut at PHRASE characters.
const PHRASES = 3;
const PHRASE = 40;

// gather puts tells into the rows of a strip. at returns how far down the strip a tell is, and a row
// holds all the tells that fall in it, in order.
function gather(tells, at, height) {
  const rows = new Map();
  const last = Math.max(0, Math.floor(height / ROW) - 1);
  for (const tell of tells) {
    const row = Math.min(Math.max(0, Math.floor(at(tell) / ROW)), last);
    if (rows.has(row)) rows.get(row).push(tell);
    else rows.set(row, [tell]);
  }
  return [...rows].sort(([a], [b]) => a - b).map(([row, held]) => ({ top: row * ROW, tells: held }));
}

// reached gives each row the area that takes its clicks. Where two would meet, each ends halfway, so
// the nearest one wins.
function reached(rows) {
  const middle = (row) => row.top + ROW / 2;
  return rows.map((row, i) => {
    const above = i > 0 ? (middle(rows[i - 1]) + middle(row)) / 2 : -Infinity;
    const below = i < rows.length - 1 ? (middle(row) + middle(rows[i + 1])) / 2 : Infinity;
    const from = Math.max(middle(row) - REACH / 2, above);
    return { ...row, from, height: Math.min(middle(row) + REACH / 2, below) - from };
  });
}

// labelOf names the tells of a row, a few of them in words.
function labelOf(tells) {
  // A phrase can end in a comma of its own, which reads as two in a list.
  const phrases = [...new Set(tells.map((t) => clip(t.text, PHRASE).replace(/[,;:]$/, "")))];
  const more = phrases.length > PHRASES ? ", …" : "";
  return `${tells.length} ${tells.length === 1 ? "tell" : "tells"}: ${phrases.slice(0, PHRASES).join(", ")}${more}`;
}

// lookOf returns the classes of the mark of a row.
function lookOf(tells) {
  const fixable = tells.some((t) => t.finding.replacement !== undefined);
  return `slop-chop-heat ${fixable ? "can-fix" : "needs-you"} is-${Math.min(tells.length, STEPS)}`;
}

// along returns how far down the text a tell is, from the heights the editor keeps. A long paragraph
// is one line to the editor, so a tell inside it is placed by how much of the paragraph is before it.
function along(view, tell) {
  const block = view.lineBlockAt(tell.from);
  return block.top + (block.height * (tell.from - block.from)) / Math.max(1, block.length);
}

// clearOf returns how much of a window's height is free at its right edge, since the app's status bar
// lies over the bottom of a note.
function clearOf(scroller, box) {
  const bar = scroller.ownerDocument.querySelector(".status-bar");
  const over = bar && bar.getBoundingClientRect();
  const covers = over && over.height > 0 && over.left < box.right && over.right > box.right - FLOATING - WIDTH;
  const free = covers && over.top > box.top ? over.top - box.top : Infinity;
  return Math.min(scroller.clientHeight, free);
}

// Strip draws the marks of one editor.
class Strip {
  // constructor takes the view, and what says whether it shows motion.
  constructor(view, moves) {
    this.view = view;
    this.moves = moves;
    this.el = view.dom.ownerDocument.createElement("div");
    this.el.className = "slop-chop-strip";
    // Next tell, Previous tell, and the panel do the same from the keyboard.
    this.el.setAttribute("aria-hidden", "true");
    this.marks = [];
    this.leaving = new Map();
    this.fixed = false;
    this.request = { key: this, read: () => this.read(), write: (found) => this.write(found) };
    // What the app puts above the text moves it without a word from the editor.
    const Observer = view.dom.ownerDocument.defaultView.ResizeObserver;
    if (Observer) {
      this.observer = new Observer(() => view.requestMeasure(this.request));
      for (const el of [view.scrollDOM, view.scrollDOM.firstElementChild]) this.observer.observe(el);
    }
    view.requestMeasure(this.request);
  }

  // update asks for a new drawing when the tells or the layout changed, or a show has landed.
  update({ view, startState, state, transactions, geometryChanged }) {
    if (transactions.some((tr) => tr.docChanged && tr.isUserEvent(USER_EVENT))) this.fixed = true;
    if (transactions.some((tr) => tr.isUserEvent("undo"))) this.fixed = false;
    const changed = startState.field(tellsField) !== state.field(tellsField);
    if (changed || geometryChanged || covered(startState) !== covered(state)) view.requestMeasure(this.request);
  }

  // read measures where the marks belong, or returns null while a show holds the ones that are there.
  read() {
    const { view } = this;
    if (covered(view.state)) return null;
    const none = { rows: [], host: view.dom, top: 0, right: 0, height: 0 };
    const tells = visible(view.state.field(tellsField));
    const { scrollDOM: scroller } = view;
    if (tells.length === 0 || scroller.clientHeight === 0) return none;

    const box = scroller.getBoundingClientRect();
    const bar = scroller.offsetWidth - scroller.clientWidth;
    const right = bar || FLOATING;
    const line = view.contentDOM.querySelector(".cm-line") || view.contentDOM;
    if (line.getBoundingClientRect().right > box.right - right - WIDTH) return none;

    const start = view.documentTop - box.top + scroller.scrollTop;
    // The app leaves room to scroll past the end, which is no part of the text.
    const text = view.lineBlockAt(view.state.doc.length).bottom;
    const end = start + text;
    if (end <= scroller.clientHeight) {
      // The strip scrolls with the text, so the marks stay beside their lines.
      const at = (tell) => {
        const seen = view.coordsAtPos(tell.from, 1);
        const y = seen ? (seen.top + seen.bottom) / 2 - box.top + scroller.scrollTop : start + along(view, tell);
        return y - start;
      };
      return { rows: reached(gather(tells, at, text)), host: scroller, top: start, right: bar ? 0 : FLOATING, height: text };
    }
    const height = clearOf(scroller, box);
    const rows = gather(tells, (tell) => ((start + along(view, tell)) / end) * height, height);
    return { rows: reached(rows), host: view.dom, top: box.top - view.dom.getBoundingClientRect().top, right, height };
  }

  // write puts the marks where they belong. One whose tells are partly gone is still the same mark.
  write(found) {
    if (!found) return;
    const { rows, host, top, right, height } = found;
    if (rows.length > 0) {
      if (this.el.parentNode !== host) host.append(this.el);
      Object.assign(this.el.style, { top: `${top}px`, right: `${right}px`, height: `${height}px` });
    }
    const old = new Map(this.marks.flatMap((mark) => mark.ids.map((id) => [id, mark])));
    const kept = new Set();
    const next = rows.map((row) => {
      const mark = row.tells.map((t) => old.get(t.id)).find((m) => m && !kept.has(m)) || this.add();
      kept.add(mark);
      return this.draw(mark, row);
    });
    const shrink = this.fixed && this.moves(this.view);
    for (const mark of this.marks) if (!kept.has(mark)) this.drop(mark.el, shrink);
    this.marks = next;
    this.fixed = false;
  }

  // add returns a new mark.
  add() {
    const el = this.el.ownerDocument.createElement("div");
    el.append(this.el.ownerDocument.createElement("span"));
    // The keyboard stays in the note, and the editor makes no selection of the press.
    el.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    const mark = { el, ids: [], look: "" };
    el.addEventListener("click", () => this.jump(mark));
    this.el.append(el);
    return mark;
  }

  // draw brings a mark up to date with its row, and touches the page only where it differs.
  draw(mark, { tells, top, from, height }) {
    const look = [lookOf(tells), from, height, top, labelOf(tells)].join("\n");
    mark.ids = tells.map((t) => t.id);
    if (look === mark.look) return mark;
    mark.look = look;
    mark.el.className = lookOf(tells);
    mark.el.setAttribute("aria-label", labelOf(tells));
    mark.el.setAttribute("data-tooltip-position", "left");
    Object.assign(mark.el.style, { top: `${from}px`, height: `${height}px` });
    mark.el.firstChild.style.top = `${top - from}px`;
    return mark;
  }

  // drop takes a mark away, at once or by shrinking it.
  drop(el, shrink) {
    if (!shrink) {
      el.remove();
      return;
    }
    el.classList.add("is-leaving");
    const timer = window.setTimeout(() => {
      this.leaving.delete(el);
      el.remove();
    }, SHRINK_MS);
    this.leaving.set(el, timer);
  }

  // jump puts the cursor at the first tell of a mark.
  jump({ ids }) {
    const tell = ids.map((id) => tellById(this.view.state, id)).find(Boolean);
    if (tell) goTo(this.view, tell);
  }

  destroy() {
    if (this.observer) this.observer.disconnect();
    for (const timer of this.leaving.values()) window.clearTimeout(timer);
    this.el.remove();
  }
}

// heatStrip returns the strip as an extension. moves says whether a view shows motion.
function heatStrip(moves) {
  return ViewPlugin.define((view) => new Strip(view, moves));
}

module.exports = { gather, heatStrip, labelOf, reached };
