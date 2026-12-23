/* The review of a vault chop by change: one row for each swap, which opens to show its places. */
"use strict";

const { addTick } = require("./changes-modal");
const { plural } = require("./chop");
const { nameOf } = require("./notes-window");
const { describe, swapsIn } = require("./swaps");
const { clip } = require("./tell");

// The app shows an aria-label as a tooltip, so a row is named by its own words, which needs ids.
let ids = 0;

// ByChange draws the swaps of a batch in a part of the page. The choices live in the notes: set takes a
// note, the indexes of some of its edits, and whether each is wanted, and changed hears when that is done.
// saw hears the edits that are shown.
class ByChange {
  constructor(pane, items, { set, changed, saw }) {
    Object.assign(this, { pane, items, set, changed, saw });
    this.rows = [];
    this.open = new Set();
    // The choices of a swap that was left out whole, in case it is wanted after all.
    this.kept = new Map();
    this.isReady = false;
    pane.createEl("p", { cls: "slop-chop-status", text: "The list is here once every note is planned." });
    pane.addEventListener("keydown", (event) => this.key(event));
  }

  // refresh groups the changes again. Rows that are there keep their order, so nothing jumps.
  refresh() {
    const order = new Map(this.rows.map(({ swap }, i) => [swap.key, i]));
    const at = (swap) => order.get(swap.key) ?? order.size;
    const swaps = swapsIn(this.items).sort((a, b) => at(a) - at(b));
    const focus = this.focused();
    this.isReady = true;
    this.kept.clear();
    this.pane.empty();
    if (swaps.length === 0) this.pane.createEl("p", { cls: "slop-chop-status", text: "Nothing here can be fixed by itself." });
    const list = this.pane.createEl("ul", { cls: "slop-chop-swaps" });
    this.rows = swaps.map((swap) => this.addRow(list, swap));
    for (const row of this.rows) if (this.open.has(row.swap.key)) this.fill(row);
    this.changed();
    if (!focus) return;
    const row = this.rows.find((r) => r.swap.key === focus.key) || this.rows[0];
    if (row) (row.boxes[focus.place] || row.box).focus();
  }

  // focused returns which row and place the keyboard is on, or null.
  focused() {
    const { activeElement } = this.pane.ownerDocument;
    const row = this.rows.find((r) => r.el.contains(activeElement));
    return row ? { key: row.swap.key, place: row.boxes.indexOf(activeElement) } : null;
  }

  // addRow adds the row of a swap and returns its parts.
  addRow(list, swap) {
    const el = list.createEl("li");
    const head = el.createDiv({ cls: "slop-chop-pick slop-chop-swap" });
    const id = `slop-chop-swap-${ids++}`;
    const box = head.createEl("input", { attr: { type: "checkbox", "aria-labelledby": `${id} ${id}-count` } });
    const button = head.createEl("button", { cls: "slop-chop-pick-name", attr: { type: "button", tabindex: "-1" } });
    const { name, was, now } = swap.label;
    const says = name || `${clip(was)} → ${now ? clip(now) : "cut"}`;
    button.createSpan({ cls: "slop-chop-pick-title", text: says, attr: { id } });
    const count = head.createSpan({ cls: "slop-chop-pick-score", attr: { id: `${id}-count` } });
    const row = { swap, says, id, el, head, box, button, count, list: null, boxes: [] };
    box.addEventListener("change", () => this.tick(row, box.checked));
    button.addEventListener("click", () => {
      this.toggle(row);
      box.focus();
    });
    return row;
  }

  // toggle opens a row, or closes it.
  toggle(row) {
    const { key } = row.swap;
    if (this.open.delete(key)) {
      row.list.remove();
      Object.assign(row, { list: null, boxes: [] });
    } else {
      this.open.add(key);
      this.fill(row);
    }
    this.changed();
  }

  // fill lists the places of a swap, each with its note.
  fill(row) {
    row.list = row.el.createEl("ul", { cls: "slop-chop-places", attr: { "aria-labelledby": row.id } });
    row.boxes = row.swap.places.map((place) => {
      const { item, edits } = place;
      const box = addTick(row.list, describe(place), true, (on) => {
        this.kept.delete(row.swap.key);
        this.set(item, edits, edits.map(() => on));
        this.changed();
      });
      const { path } = item.file;
      box.parentElement.createSpan({ cls: "slop-chop-change-about", text: nameOf(path), attr: { title: path } });
      return box;
    });
    this.look([row]);
  }

  // look reports the places of the open rows as seen, when this is on screen.
  look(rows = this.rows.filter((r) => r.list)) {
    if (this.pane.hidden || rows.length === 0) return;
    this.saw(rows.flatMap(({ swap }) => swap.places.flatMap(({ item, edits }) => edits.map((i) => item.plan.edits[i]))));
  }

  // tick leaves out every place of a swap, or takes them in with the choices they had.
  tick({ swap }, on) {
    const { key, places } = swap;
    const now = places.map(({ item, edits }) => edits.map((i) => item.ticked[i]));
    const kept = this.kept.get(key);
    this.kept.delete(key);
    if (!on && now.flat().includes(false)) this.kept.set(key, now);
    places.forEach(({ item, edits }, n) => this.set(item, edits, on && kept ? kept[n] : edits.map(() => on)));
    this.changed();
  }

  // forget drops the choices held for swaps that were left out, once a note was changed by hand.
  forget() {
    this.kept.clear();
  }

  // draw writes every row again, in place.
  draw() {
    this.rows.forEach(({ swap, head, box, button, count, boxes }) => {
      const { places } = swap;
      const states = places.map(({ item, edits }) => edits.map((i) => item.ticked[i]));
      const on = states.filter((s) => s.includes(true)).length;
      const notes = new Set(places.map(({ item }) => item)).size;
      const all = `${plural(places.length, "place")} in ${plural(notes, "note")}`;
      count.setText(on > 0 && on < places.length ? `${on} of ${all}` : all);
      box.checked = on > 0;
      box.indeterminate = on > 0 && states.flat().includes(false);
      head.classList.toggle("is-out", on === 0);
      button.setAttribute("aria-expanded", String(this.open.has(swap.key)));
      boxes.forEach((b, i) => {
        b.checked = states[i].includes(true);
        b.indeterminate = b.checked && states[i].includes(false);
        b.parentElement.classList.toggle("is-put-back", !b.checked);
      });
    });
    this.rove();
  }

  // rove leaves one stop for the Tab key: the box the keyboard is on, or the first.
  rove() {
    const stops = this.stops();
    const { activeElement } = this.pane.ownerDocument;
    const at = stops.includes(activeElement) ? activeElement : stops.find((el) => el.tabIndex === 0) || stops[0];
    for (const el of stops) el.tabIndex = el === at ? 0 : -1;
  }

  // stops returns every checkbox in the order it is read.
  stops() {
    return this.rows.flatMap((r) => [r.box, ...r.boxes]);
  }

  // key moves with the arrows. Right opens a row and then goes into it, and left comes back and closes it.
  key(event) {
    const { key, target } = event;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const row = this.rows.find((r) => r.el.contains(target));
    if (!row || !/^Arrow(Up|Down|Left|Right)$/.test(key)) return;
    event.preventDefault();
    const stops = this.stops();
    const isPlace = row.boxes.includes(target);
    const at = isPlace ? target : row.box;
    let to = at;
    if (key === "ArrowDown") to = stops[stops.indexOf(at) + 1] || at;
    else if (key === "ArrowUp") to = stops[stops.indexOf(at) - 1] || at;
    else if (key === "ArrowLeft" && isPlace) to = row.box;
    else if (key === "ArrowRight" && !isPlace && row.list) to = row.boxes[0];
    else if (!isPlace && Boolean(row.list) === (key === "ArrowLeft")) this.toggle(row);
    to.focus();
    this.rove();
  }
}

module.exports = { ByChange };
