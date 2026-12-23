/* The review of a vault chop: every note and every change with a checkbox, before anything changes. */
"use strict";

const { CLEAN, FAILED, OFF, READY, WAITING } = require("./batch");
const { ByChange } = require("./by-change");
const { addTick } = require("./changes-modal");
const { Chop, plural } = require("./chop");
const { NotesWindow, nameOf } = require("./notes-window");

// KEPT says how long the way back lasts, and what is kept for it.
const KEPT = "You can undo this for 7 days, or until your next vault chop. Until then the plugin keeps the replaced words in its own folder in this vault.";

// The tabs of the window.
const BY_NOTE = "By note";
const BY_CHANGE = "By change";

// VaultReview lists the plans of a batch as they are made. replaces is the date of the vault chop whose
// way back would go, if there is one. chop starts the run once the window is closed.
class VaultReview extends NotesWindow {
  constructor(app, batch, { replaces, chop, closed }) {
    super(app, batch.items);
    Object.assign(this, { batch, replaces, chop, closed });
    this.seen = new Set();
    // The edits that were shown by change. A note is looked at once all it would change was shown.
    this.shown = new WeakSet();
    this.tab = BY_NOTE;
    // The choices of a note that was left out whole, in case it is wanted after all.
    this.kept = new Map();
    this.planning = null;
  }

  // onOpen builds the window and starts planning, the first note first.
  onOpen() {
    this.build("Review the vault chop");
    this.addTabs();
    this.foot.createEl("p", { cls: "slop-chop-kept", text: KEPT + (this.replaces ? ` The way back from your vault chop of ${this.replaces} goes when you chop.` : "") });
    const go = this.foot.createDiv({ cls: "slop-chop-go" });
    this.unseen = go.createSpan({ cls: "slop-chop-unseen" });
    this.button = go.createEl("button", { cls: "mod-cta", attr: { type: "button" } });
    this.button.addEventListener("click", () => this.go());
    this.scope.register(["Mod"], "Enter", () => {
      this.go();
      return false;
    });
    this.show(this.notes[0]);
    this.plan();
  }

  // addTabs adds the two tabs and the list by change.
  addTabs() {
    const { contentEl, sides } = this;
    const bar = contentEl.createDiv({ cls: "slop-chop-tabs", attr: { role: "tablist" } });
    const pane = contentEl.createDiv({ cls: "slop-chop-by-change" });
    sides.before(bar);
    sides.after(pane);
    this.swaps = new ByChange(pane, this.notes, {
      set: (item, edits, wanted) => this.set(item, edits, wanted),
      changed: () => this.draw(),
      saw: (edits) => {
        for (const edit of edits) this.shown.add(edit);
      },
    });
    this.tabs = [[BY_NOTE, sides], [BY_CHANGE, pane]].map(([name, panel]) => {
      const id = `slop-chop-tab-${name.replace(" ", "-").toLowerCase()}`;
      const tab = bar.createEl("button", { text: name, cls: "slop-chop-tab", attr: { type: "button", role: "tab", id } });
      tab.addEventListener("click", () => this.turn(name));
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", id);
      return { name, tab, panel };
    });
    bar.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      this.turn(this.tab === BY_NOTE ? BY_CHANGE : BY_NOTE);
      this.tabs.find((t) => t.name === this.tab).tab.focus();
    });
    this.turn(this.tab);
  }

  // turn shows a tab. Both show the same choices.
  turn(name) {
    this.tab = name;
    for (const { name: own, tab, panel } of this.tabs) {
      const isAt = own === name;
      tab.setAttribute("aria-selected", String(isAt));
      tab.tabIndex = isAt ? 0 : -1;
      panel.hidden = !isAt;
    }
    if (!this.button) return;
    if (name === BY_NOTE) {
      this.refill();
      return;
    }
    this.swaps.look();
    this.draw();
  }

  // set writes the choices for some edits of a note. In a note that is left out whole, a swap that is not
  // wanted stays out if the note comes back.
  set(item, edits, wanted) {
    const isOut = !item.ticked.includes(true);
    if (isOut && !wanted.includes(true)) {
      const kept = [...(this.kept.get(item) || item.ticked.map(() => true))];
      for (const i of edits) kept[i] = false;
      this.kept.set(item, kept);
    } else {
      edits.forEach((i, n) => (item.ticked[i] = wanted[n]));
      this.kept.delete(item);
    }
  }

  // isSeen reports whether what a note would change was looked at, in either tab.
  isSeen(item) {
    return this.seen.has(item) || item.ticked.every((on, i) => !on || this.shown.has(item.plan.edits[i]));
  }

  // onClose stops the planning.
  onClose() {
    this.batch.cancel();
    super.onClose();
  }

  // plan works out the notes that wait, and does it again when one starts to wait as it ends.
  plan() {
    this.planning ||= this.batch
      .plan((item, isDone) => {
        if (this.gone) return;
        if (isDone && item === this.at) this.refill();
        else this.draw();
        if (isDone && this.swaps.isReady) this.swaps.refresh();
      })
      .finally(() => {
        this.planning = null;
        if (this.gone) return;
        if (this.batch.problem) this.status.setText(`Planning stopped, because three notes in a row failed: ${this.batch.problem}`);
        else if (this.batch.in(WAITING).length > 0) this.plan();
        if (!this.planning) this.swaps.refresh();
        this.draw();
        const { activeElement } = this.contentEl.ownerDocument;
        const first = this.rows.find((r) => !r.box.disabled);
        if (first && !(activeElement && this.contentEl.contains(activeElement))) first.box.focus();
      });
    return this.planning;
  }

  // moved has a note that changed planned again. Its choices stay.
  moved(file) {
    if (this.gone || !this.batch.moved(file)) return;
    this.status.setText("A note changed, so its list was refreshed.");
    this.draw();
    this.plan();
  }

  // show marks a note as looked at once there is something to see.
  fill(item) {
    this.batch.prefer(item);
    const { plan, state, file } = item;
    this.head(file.path, "Open in new window", () => this.openNote(file));
    if (state !== READY || !plan) {
      this.pane.createEl("p", { cls: "slop-chop-status", text: { ...ABOUT, [FAILED]: `This note could not be read: ${item.problem}` }[state] || "Planning…" });
      return;
    }
    if (this.tab === BY_NOTE) this.seen.add(item);
    const list = this.pane.createEl("ul");
    new Chop(plan.text, plan.edits).describe().forEach((change, i) =>
      addTick(list, change, item.ticked[i], (on) => {
        item.ticked[i] = on;
        this.kept.delete(item);
        this.swaps.forget();
        this.draw();
      }),
    );
  }

  // tick leaves a whole note out, or takes it in with the choices it had.
  tick(item, on) {
    if (on) item.ticked = this.kept.get(item) || item.plan.edits.map(() => true);
    else {
      if (item.ticked.includes(false)) this.kept.set(item, item.ticked);
      item.ticked = item.ticked.map(() => false);
    }
    this.swaps.forget();
    if (item === this.at) this.refill();
    else this.show(item);
  }

  // row returns what the row of a note says. The second score is only known when every change is made.
  row(item) {
    const { file, plan, problem, state, ticked } = item;
    const name = nameOf(file.path);
    if (state !== READY || !plan) {
      const detail = item === this.batch.now ? "Planning…" : { ...SHORT, [FAILED]: problem }[state] || "Planning…";
      return { name, detail, isOut: state !== WAITING && state !== READY };
    }
    const on = ticked.filter(Boolean).length;
    const { score, after } = plan.found;
    const falls = on === ticked.length && plan.whole && after.score.value < score.value;
    return {
      name,
      detail: on === ticked.length || on === 0 ? plural(ticked.length, "change") : `${on} of ${plural(ticked.length, "change")}`,
      score: falls ? `${score.value} → ${after.score.value}` : String(score.value),
      canTick: true,
      ticked: on > 0,
      some: on > 0 && on < ticked.length,
      isNew: !this.isSeen(item),
      isOut: on === 0,
    };
  }

  // draw also writes the list by change and what the button will do.
  draw() {
    super.draw();
    this.swaps.draw();
    const { batch, button, planning } = this;
    const chosen = batch.chosen();
    const waiting = batch.in(WAITING).length + (batch.now ? 1 : 0);
    const changes = chosen.reduce((n, item) => n + item.ticked.filter(Boolean).length, 0);
    const isReady = !planning || (waiting === 0 && !batch.now);
    button.disabled = !isReady || changes === 0;
    if (!isReady) button.setText(`Planning ${Math.min(batch.items.length - waiting + 1, batch.items.length)} of ${batch.items.length}`);
    else button.setText(changes === 0 ? "Nothing to chop" : `Chop ${plural(changes, "change")} in ${plural(chosen.length, "note")}`);
    const unseen = chosen.filter((item) => !this.isSeen(item)).length;
    this.unseen.setText(isReady && unseen > 0 ? `${unseen} not looked at yet.` : "");
  }

  // go closes the window and starts the run.
  go() {
    if (this.button.disabled) return;
    this.close();
    this.chop();
  }

  // openNote shows a note in a window of its own, so the choices made here stay.
  openNote(file) {
    this.app.workspace.getLeaf("window").openFile(file);
  }
}

// ABOUT says why there are no changes to show for a note, and SHORT says it in its row.
const ABOUT = {
  [CLEAN]: "Nothing here can be fixed by itself.",
  [OFF]: "Checking is off for this note now, so it is left alone.",
};
const SHORT = { [WAITING]: "Waiting", [CLEAN]: "Nothing to fix", [OFF]: "Turned off" };

module.exports = { VaultReview };
