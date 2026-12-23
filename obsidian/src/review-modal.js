/* The window that lists what a chop would change, before anything does. */
"use strict";

const { Modal } = require("obsidian");
const { addChange } = require("./changes-modal");
const { Chop, carryTicks, plural } = require("./chop");

// ReviewModal lists each change with a checkbox. apply takes the plan, which of its changes are
// ticked, and what closes the window just before the note changes, so the change can be seen. It
// resolves with whether the note still allowed it. replan resolves with the plan for the
// note as it is now, which is the same one while the note has not changed.
class ReviewModal extends Modal {
  constructor(app, plan, { apply, replan, closed }) {
    super(app);
    Object.assign(this, { plan, apply, replan, closed });
    this.ticked = plan.edits.map(() => true);
    this.busy = false;
    this.again = false;
    this.gone = false;
  }

  // onOpen builds the window.
  onOpen() {
    this.setTitle("Review changes");
    this.contentEl.addClass("slop-chop-changes");
    this.status = this.contentEl.createEl("p", { cls: "slop-chop-status", attr: { role: "status" } });
    this.list = this.contentEl.createEl("ul");
    const foot = this.contentEl.createDiv({ cls: "slop-chop-review-foot" });
    this.button = foot.createEl("button", { cls: "mod-cta" });
    this.button.addEventListener("click", () => this.go());
    this.scope.register(["Mod"], "Enter", () => {
      this.go();
      return false;
    });
    this.draw();
    if (this.boxes[0]) this.boxes[0].focus();
  }

  // onClose clears the window.
  onClose() {
    this.gone = true;
    this.contentEl.empty();
    this.closed();
  }

  // draw lists the changes of the plan.
  draw() {
    const at = this.boxes ? this.boxes.indexOf(document.activeElement) : -1;
    this.list.empty();
    this.boxes = new Chop(this.plan.text, this.plan.edits).describe().map((c, i) => this.addRow(c, i));
    if (at >= 0) (this.boxes[Math.min(at, this.boxes.length - 1)] || this.button).focus();
    this.count();
  }

  // addRow adds one change and returns its checkbox.
  addRow(change, index) {
    const row = this.list.createEl("li").createEl("label", { cls: "slop-chop-change" });
    const box = row.createEl("input", { attr: { type: "checkbox" } });
    box.checked = this.ticked[index];
    row.classList.toggle("is-put-back", !box.checked);
    box.addEventListener("change", () => {
      this.ticked[index] = box.checked;
      row.classList.toggle("is-put-back", !box.checked);
      this.count();
    });
    addChange(row, change);
    return box;
  }

  // count writes how many changes are ticked on the button.
  count() {
    const n = this.ticked.filter(Boolean).length;
    this.button.setText(`Chop ${plural(n, "change")}`);
    this.button.disabled = this.busy || n === 0;
  }

  // go makes the ticked changes, or refreshes the list if the note has moved on.
  async go() {
    if (this.busy || !this.ticked.some(Boolean)) return;
    let applied = false;
    const failed = await this.work("Could not chop: ", async () => {
      applied = await this.apply(this.plan, this.ticked, () => this.close());
    });
    if (!applied && !failed) await this.refresh();
  }

  // refresh lists the changes again if the note has changed. Choices that still match stay.
  async refresh() {
    if (this.gone) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    await this.work("Could not check the note again: ", async () => {
      do {
        this.again = false;
        const next = await this.replan(this.plan);
        if (this.gone || next === this.plan) continue;
        this.ticked = carryTicks(this.plan, this.ticked, next);
        this.plan = next;
        this.status.setText(
          "The note changed, so this list was refreshed." + (next.edits.length > 0 ? "" : " Nothing to chop."),
        );
        this.draw();
      } while (this.again && !this.gone);
    });
  }

  // work runs one step with the button off, and reports whether it failed.
  async work(problem, step) {
    this.busy = true;
    this.count();
    try {
      await step();
      return false;
    } catch (err) {
      this.status.setText(problem + ((err && err.message) || err));
      return true;
    } finally {
      this.busy = false;
      this.count();
    }
  }
}

module.exports = { ReviewModal };
