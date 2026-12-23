/* Tests of the review of a vault chop by change: the grouping over real plans, and the tab. Run after
   make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { obsidian, ThreadWorker } = require("./stubs");
const { until } = require("./panel");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const PLAIN = "The cat sat on the mat and looked out at the rain for a good long time before it went to sleep by the fire in the next room. ";
const VAULT = {
  "work/a.md": `${PLAIN}In summary, we leverage it. Leverage it now. Moreover, we leverage a robust plan.`,
  "work/b.md": `${PLAIN}In summary, this is a groundbreaking new plan, and we leverage it.`,
  "c.md": `${PLAIN}We unlock the full potential of it , and it is robust.`,
};

// review opens the review of every note of a vault and waits for its plans.
async function review(t, files) {
  globalThis.Worker = ThreadWorker;
  const plugin = new SlopChop({ welcomed: true });
  const { app } = plugin;
  Object.assign(app.files, files);
  await plugin.onload();
  t.after(() => plugin.onunload());
  plugin.vault.review(Object.keys(files).map((f) => app.file(f)));
  const modal = obsidian.opened;
  await planned(modal);
  return { app, plugin, modal, vault: plugin.vault, swaps: modal.swaps };
}

// planned waits until the button says what it will do.
const planned = (modal) => until(() => !modal.planning && /^(Chop |Nothing)/.test(modal.button.textContent), "the plans");

// tick clicks a checkbox the way a person does.
const tick = (box) => box.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));

const rowOf = (swaps, says) => swaps.rows.find((r) => r.says === says);
const list = (swaps) => swaps.rows.map((r) => `${r.says}, ${r.count.textContent}`);
const wanted = (modal) => modal.batch.items.map((item) => item.ticked.map(Number).join(""));
const changes = (modal) => Number(modal.button.textContent.match(/\d+/)?.[0] || 0);
const turn = (modal, name) => modal.tabs.find((tab) => tab.name === name).tab.click();

test("the same swap is one row, whatever its capital or the change it is part of", async (t) => {
  const { swaps } = await review(t, VAULT);
  const got = list(swaps);
  assert.strictEqual(got[0], "leverage → use, 4 places in 2 notes");
  for (const want of [
    "robust → solid, 2 places in 2 notes",
    "In summary, → cut, 2 places in 2 notes",
    "Moreover, → cut, 1 place in 1 note",
    "groundbreaking new → new, 1 place in 1 note",
    "unlock the full potential of → get the most from, 1 place in 1 note",
    "Space before punctuation, 1 place in 1 note",
  ]) assert.ok(got.includes(want), `${want} in ${got.join(" | ")}`);
  assert.ok(!got.some((row) => row.startsWith("groundbreaking →")), "a word inside a phrase is not a swap of its own");
  assert.strictEqual(new Set(got).size, got.length);
});

test("every change of every note stands in some row", async (t) => {
  const { modal, swaps } = await review(t, VAULT);
  for (const item of modal.batch.items) {
    const found = new Set(swaps.rows.flatMap((r) => r.swap.places.filter((p) => p.item === item).flatMap((p) => p.edits)));
    assert.strictEqual(found.size, item.plan.edits.length);
  }
});

test("unticking a row stops the swap everywhere, in both tabs and in the notes", async (t) => {
  const { app, modal, swaps, vault } = await review(t, VAULT);
  const all = changes(modal);
  await turn(modal, "By change");
  const row = rowOf(swaps, "leverage → use");
  tick(row.box);
  assert.strictEqual(changes(modal), all - 4);
  assert.strictEqual(row.box.checked, false);
  assert.strictEqual(rowOf(swaps, "Moreover, → cut").box.checked, false, "it goes with the swap it is joined to");
  await turn(modal, "By note");
  assert.strictEqual(modal.rows[0].box.indeterminate, true);
  assert.ok(modal.pane.all("ul input").some((box) => !box.checked));
  await modal.button.click();
  await until(() => !vault.isBusy(), "the end");
  assert.strictEqual(app.files["work/a.md"].match(/leverage/gi).length, 3);
  assert.strictEqual(app.files["work/b.md"].match(/leverage/gi).length, 1);
  assert.ok(!/robust/.test(app.files["c.md"]));
});

test("a row opens to its places, one can stay out, and the row brings back the same choices", async (t) => {
  const { modal, swaps } = await review(t, VAULT);
  await turn(modal, "By change");
  const row = rowOf(swaps, "leverage → use");
  await row.button.click();
  assert.strictEqual(row.button.getAttribute("aria-expanded"), "true");
  assert.deepStrictEqual(row.list.all(".slop-chop-change-about").map((el) => el.textContent), ["a", "a", "a", "b"]);
  tick(row.boxes[1]);
  assert.strictEqual(row.count.textContent, "3 of 4 places in 2 notes");
  assert.strictEqual(row.box.indeterminate, true);
  const before = wanted(modal);
  tick(row.box);
  assert.ok(row.boxes.every((box) => !box.checked));
  tick(row.box);
  assert.deepStrictEqual(wanted(modal), before);
  await row.button.click();
  assert.strictEqual(row.el.all("ul").length, 0);
});

test("a swap that was stopped stays out of a note that is left out and comes back", async (t) => {
  const { modal, swaps } = await review(t, VAULT);
  const [a] = modal.batch.items;
  tick(modal.rows[0].box);
  assert.ok(!a.ticked.includes(true));
  tick(rowOf(swaps, "leverage → use").box);
  assert.ok(!a.ticked.includes(true));
  tick(modal.rows[0].box);
  const { places } = rowOf(swaps, "leverage → use").swap;
  for (const { item, edits } of places) for (const i of edits) assert.strictEqual(item.ticked[i], false);
  assert.ok(a.ticked.includes(true));
});

test("a note counts as looked at once all it would change was shown by change", async (t) => {
  const { modal, swaps } = await review(t, VAULT);
  assert.strictEqual(modal.unseen.textContent, "2 not looked at yet.");
  await turn(modal, "By change");
  for (const row of swaps.rows.filter((r) => r.swap.places.some((p) => p.item.file.path === "c.md"))) await row.button.click();
  assert.strictEqual(modal.unseen.textContent, "1 not looked at yet.");
  assert.strictEqual(modal.rows[2].el.classList.contains("is-new"), false);
});

test("a note that changes keeps the rows in place, what is open, and the choices", async (t) => {
  const { app, modal, swaps } = await review(t, VAULT);
  await turn(modal, "By change");
  await rowOf(swaps, "leverage → use").button.click();
  tick(rowOf(swaps, "robust → solid").box);
  const order = swaps.rows.map((r) => r.says);
  app.files["c.md"] += " We utilize it. We utilize it. We utilize it. We utilize it. We utilize it.";
  app.trigger("modify", app.file("c.md"));
  await until(() => rowOf(swaps, "utilize → use"), "the new swap");
  await planned(modal);
  assert.deepStrictEqual(swaps.rows.map((r) => r.says), [...order, "utilize → use"]);
  assert.strictEqual(rowOf(swaps, "leverage → use").boxes.length, 4);
  assert.strictEqual(rowOf(swaps, "robust → solid").box.checked, false);
});

test("the arrows switch the tabs, open a row, go into it, and close it", async (t) => {
  const { modal, swaps } = await review(t, VAULT);
  const key = (name) => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  modal.tabs[0].tab.focus();
  key("ArrowRight");
  assert.strictEqual(modal.sides.hidden, true);
  assert.strictEqual(document.activeElement, modal.tabs[1].tab);
  const [first, second] = swaps.rows;
  first.box.focus();
  key("ArrowRight");
  assert.strictEqual(first.boxes.length, 4);
  assert.strictEqual(document.activeElement, first.box);
  key("ArrowRight");
  assert.strictEqual(document.activeElement, first.boxes[0]);
  assert.strictEqual(swaps.stops().filter((el) => el.tabIndex === 0).length, 1);
  key("ArrowLeft");
  key("ArrowLeft");
  assert.strictEqual(first.boxes.length, 0);
  key("ArrowDown");
  assert.strictEqual(document.activeElement, second.box);
  key("ArrowUp");
  assert.strictEqual(document.activeElement, first.box);
});
