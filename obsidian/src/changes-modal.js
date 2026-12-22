/* The window that lists what a chop changed. */
"use strict";

const { Modal } = require("obsidian");

// visible shows a line break, which would otherwise look like nothing.
function visible(text) {
  return text.replace(/\n/g, "↵\n");
}

// addChange writes one change: the text taken out, the text put in, and a few words around them.
function addChange(parent, change) {
  const text = parent.createDiv({ cls: "slop-chop-change-text" });
  text.createSpan({ text: change.left });
  if (change.was) text.createEl("del", { text: visible(change.was) });
  if (change.now) text.createEl("ins", { text: visible(change.now) });
  text.createSpan({ text: change.right });
}

// ChangesModal lists each change with a button to put it back. putBack takes a change's index
// and resolves with whether the note let it.
class ChangesModal extends Modal {
  constructor(app, chop, putBack) {
    super(app);
    this.chop = chop;
    this.putBack = putBack;
  }

  // onOpen builds the list.
  onOpen() {
    this.setTitle("Changes");
    this.contentEl.addClass("slop-chop-changes");
    this.problem = this.contentEl.createEl("p", { cls: "slop-chop-problem", attr: { role: "status" } });
    const list = this.contentEl.createEl("ul");
    this.buttons = this.chop.describe().map((c, i) => this.addRow(list, c, i));
  }

  // onClose clears the window.
  onClose() {
    this.contentEl.empty();
  }

  // addRow adds one change and returns its button.
  addRow(list, change, index) {
    const row = list.createEl("li", { cls: "slop-chop-change" });
    addChange(row, change);
    const button = row.createEl("button", { text: "Put back" });
    const done = () => {
      row.addClass("is-put-back");
      button.disabled = true;
      button.setText("Put back ✓");
    };
    if (!change.standing) done();
    button.addEventListener("click", async () => {
      button.disabled = true;
      if (await this.putBack(index)) done();
      else this.refuse();
    });
    return button;
  }

  // refuse stops the window from changing a note that has moved on.
  refuse() {
    this.problem.setText("The note has changed since the chop, so nothing more can be put back from here.");
    for (const button of this.buttons) button.disabled = true;
  }
}

module.exports = { ChangesModal, addChange };
