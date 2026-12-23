/* A wide window with notes on the left and the changes of one of them on the right. */
"use strict";

const { Modal } = require("obsidian");

// NotesWindow holds the two sides and the keys that go between them. What extends it has row, which
// returns what the row of a note says, and fill, which draws the right side for a note. A note is any
// object with a path.
class NotesWindow extends Modal {
  constructor(app, notes) {
    super(app);
    this.notes = notes;
    this.at = null;
    this.gone = false;
  }

  // build adds the parts that stay.
  build(title) {
    const { contentEl, modalEl } = this;
    this.setTitle(title);
    modalEl.addClass("slop-chop-vault-window");
    contentEl.addClass("slop-chop-changes");
    this.status = contentEl.createEl("p", { cls: "slop-chop-status", attr: { role: "status" } });
    const sides = contentEl.createDiv({ cls: "slop-chop-sides" });
    const list = sides.createEl("ul", { cls: "slop-chop-notes", attr: { "aria-label": "Notes" } });
    this.pane = sides.createDiv({ cls: "slop-chop-note-changes" });
    this.rows = this.notes.map((note) => this.addNote(list, note));
    this.foot = contentEl.createDiv({ cls: "slop-chop-vault-foot" });
    contentEl.addEventListener("keydown", (event) => this.key(event));
  }

  // onClose clears the window.
  onClose() {
    this.gone = true;
    this.contentEl.empty();
    this.closed();
  }

  // addNote adds the row of a note and returns its parts.
  addNote(list, note) {
    const el = list.createEl("li", { cls: "slop-chop-pick" });
    const parts = { el };
    if (this.tick) {
      parts.box = el.createEl("input", { attr: { type: "checkbox" } });
      parts.box.addEventListener("change", () => this.tick(note, parts.box.checked));
      parts.box.addEventListener("focus", () => this.show(note));
    }
    parts.button = el.createEl("button", { cls: "slop-chop-pick-name", attr: { type: "button" } });
    parts.button.addEventListener("click", () => this.show(note));
    parts.name = parts.button.createSpan({ cls: "slop-chop-pick-title" });
    parts.detail = parts.button.createSpan({ cls: "slop-chop-pick-detail" });
    parts.score = el.createSpan({ cls: "slop-chop-pick-score" });
    // With a box in the row, that is what the keyboard stops at.
    parts.stop = parts.box || parts.button;
    parts.button.tabIndex = parts.box ? -1 : 0;
    return parts;
  }

  // draw writes every row again, in place.
  draw() {
    this.notes.forEach((note, i) => {
      const { el, box, button, name, detail, score, stop } = this.rows[i];
      const row = this.row(note);
      const isAt = note === this.at;
      name.setText(row.name);
      detail.setText(row.detail);
      score.setText(row.score || "");
      el.classList.toggle("is-at", isAt);
      el.classList.toggle("is-new", Boolean(row.isNew));
      el.classList.toggle("is-out", Boolean(row.isOut));
      if (isAt) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      if (box) {
        box.disabled = !row.canTick;
        box.checked = Boolean(row.ticked);
        box.indeterminate = Boolean(row.some);
        box.setAttribute("aria-label", [row.name, row.detail, row.score, row.isNew && "not looked at yet"].filter(Boolean).join(", "));
      }
      stop.tabIndex = isAt || !this.at ? 0 : -1;
    });
  }

  // show puts the changes of a note on the right.
  show(note) {
    if (this.at === note) return;
    this.at = note;
    this.pane.scrollTop = 0;
    this.refill();
  }

  // refill draws the right side again. The keyboard stays on the change it was on.
  refill() {
    const { activeElement } = this.pane.ownerDocument;
    const at = this.stops().indexOf(activeElement);
    this.pane.empty();
    this.fill(this.at);
    if (at >= 0) {
      const stops = this.stops();
      (stops[Math.min(at, stops.length - 1)] || this.rows[this.notes.indexOf(this.at)].stop).focus();
    }
    this.draw();
  }

  // head writes the name of a note over its changes, with its folder and what opens it.
  head(path, label, open) {
    const head = this.pane.createDiv({ cls: "slop-chop-note-head" });
    const names = head.createDiv();
    const cut = path.lastIndexOf("/");
    names.createDiv({ cls: "slop-chop-note-name", text: nameOf(path) });
    if (cut > 0) names.createDiv({ cls: "slop-chop-scan-folder", text: path.slice(0, cut) });
    const button = head.createEl("button", { text: label, cls: "slop-chop-link", attr: { type: "button" } });
    button.addEventListener("click", open);
    return head;
  }

  // stops returns what the keyboard can stop at on the right.
  stops() {
    return [...this.pane.querySelectorAll("ul input, ul button")].filter((el) => !el.disabled);
  }

  // key moves between the notes and their changes with the arrows.
  key(event) {
    const { key, target } = event;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const notes = this.rows.map((r) => r.stop).filter((el) => !el.disabled);
    const here = this.rows.find((r) => r.el.contains(target));
    const list = here ? notes : this.pane.contains(target) ? this.stops() : null;
    let to = null;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const at = list ? list.indexOf(here ? here.stop : target) : -1;
      if (at >= 0) to = list[at + (key === "ArrowDown" ? 1 : -1)] || target;
    } else if (key === "ArrowRight" && here) to = this.stops()[0];
    else if (key === "ArrowLeft" && list && !here) to = this.rows[this.notes.indexOf(this.at)].stop;
    if (!to) return;
    event.preventDefault();
    to.focus();
    if (this.rows.some((r) => r.stop === to)) this.show(this.notes[this.rows.findIndex((r) => r.stop === to)]);
  }
}

// nameOf returns the name of a note from its path.
function nameOf(path) {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
}

module.exports = { NotesWindow, nameOf };
