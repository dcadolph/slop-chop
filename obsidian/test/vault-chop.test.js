/* Tests of the vault chop, from picking to the way back, over the built plugin and its engine in a real
   thread. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { obsidian, ThreadWorker } = require("./stubs");
const { until } = require("./panel");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const WAY = ".obsidian/plugins/slop-chop/last-chop.json";
const PLAIN = "The cat sat on the mat and looked out at the rain for a good long time before it went to sleep by the fire in the next room. ";
const SLOP = `${PLAIN}In summary, we delve into a robust plan, and we leverage it. `;
const VAULT = { "work/bad.md": SLOP.repeat(3), "work/some.md": `${PLAIN.repeat(3)}We delve into it, and we utilize it.`, "clean.md": PLAIN };

// load starts the plugin over a vault and scans it. Every change to a note takes a new time, as on disk.
async function load(t, files, { stored = {}, scan = true } = {}) {
  globalThis.Worker = ThreadWorker;
  const plugin = new SlopChop({ welcomed: true });
  const { app } = plugin;
  Object.assign(app.files, files);
  Object.assign(app.stored, stored);
  const { process } = app.vault;
  app.vault.process = async (file, fn) => {
    const out = await process(file, fn);
    app.times[file.path] = (app.times[file.path] || 1) + 1;
    app.trigger("modify", app.file(file.path));
    return out;
  };
  await plugin.onload();
  t.after(async () => {
    for (const leaf of app.side) await leaf.view.onClose();
    plugin.onunload();
  });
  if (scan) {
    await plugin.commands.find((c) => c.id === "scan-vault").callback();
    await until(() => !plugin.scan.busy && !plugin.scan.working, "the scan");
  }
  const root = scan ? app.side.find((leaf) => leaf.type === "slop-chop-scan").view.contentEl : null;
  return { app, plugin, root, vault: plugin.vault };
}

const names = (root) => root.all("tbody button").map((b) => b.dataset.path);
const boxes = (root) => root.all("tbody input");
const says = (root) => (root.querySelector(".slop-chop-vault-bar").hidden ? null : root.querySelector(".slop-chop-vault-says").textContent);
const press = (root, label) => root.all("button").find((b) => b.textContent === label).click();
const labels = (root) => root.all(".slop-chop-vault-does button").map((b) => b.textContent);
const scores = (root) => root.all("tbody tr").map((tr) => tr.querySelector(".slop-chop-scan-was").textContent + tr.querySelector(".slop-chop-scan-score").textContent);

// tick clicks a checkbox the way a person does.
function tick(box, shiftKey = false) {
  box.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, shiftKey }));
}

// review picks every note, opens the window, and waits for its plans.
async function review({ root }) {
  tick(root.querySelector("thead input"));
  await press(root, "Review and chop");
  const modal = obsidian.opened;
  await until(() => /^Chop /.test(modal.button.textContent), "the plans");
  return modal;
}

// ended waits for the end of a run or an undo.
const ended = (vault) => until(() => !vault.isBusy(), "the end");

test("picking: worst first, a run with shift, the header, the limit, and notes out of sight", async (t) => {
  const files = { ...VAULT, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`many/${String(i).padStart(2, "0")}.md`, `${PLAIN}We delve into it, note ${i}.`])) };
  const { root } = await load(t, files);
  assert.strictEqual(says(root), null);
  assert.strictEqual(boxes(root).filter((b) => b.disabled).length, 1, "a note with nothing to fix has no checkbox");
  await press(root, "Pick worst 10");
  assert.strictEqual(says(root), "10 notes picked");
  assert.deepStrictEqual(boxes(root).map((b, i) => (b.checked ? i : -1)).filter((i) => i >= 0), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const filter = root.querySelector("input[type=search]");
  filter.value = "work/";
  filter.dispatchEvent(new window.Event("input"));
  assert.match(says(root), /^10 notes picked, 9 not shown$/);
  filter.value = "";
  filter.dispatchEvent(new window.Event("input"));
  await press(root, "Clear");
  assert.strictEqual(says(root), null);
  tick(boxes(root)[2]);
  tick(boxes(root)[6], true);
  assert.strictEqual(says(root), "5 notes picked");
  tick(root.querySelector("thead input"));
  assert.strictEqual(says(root), null, "the header lets go of what is picked");
  tick(root.querySelector("thead input"));
  assert.strictEqual(says(root), "25 notes picked. 25 is the most at one time, so you can read what changes.");
  assert.ok(boxes(root).filter((b) => !b.checked).every((b) => b.disabled));
});

test("nothing changes before the button, then the rows fall in place and Undo all gives back the same bytes", async (t) => {
  const loaded = await load(t, VAULT);
  const { app, root, vault } = loaded;
  const order = names(root);
  const rows = root.all("tbody tr");
  const before = scores(root);
  const modal = await review(loaded);
  assert.deepStrictEqual({ ...app.files }, VAULT);
  assert.ok(!(WAY in app.stored));
  assert.match(modal.button.textContent, /^Chop \d+ changes in 2 notes$/);
  assert.strictEqual(modal.unseen.textContent, "1 not looked at yet.");
  const { process } = app.vault;
  app.vault.process = async (...args) => {
    assert.ok(WAY in app.stored, "the way back is on disk before a note changes");
    return process(...args);
  };
  await modal.button.click();
  await ended(vault);
  assert.match(says(root), /^Chopped \d+ tells in 2 notes\. Their average went from \d+ to \d+\.$/);
  assert.deepStrictEqual(labels(root), ["Show changes", "Undo all", "Done"]);
  assert.deepStrictEqual(names(root), order);
  assert.ok(root.all("tbody tr").every((tr, i) => tr === rows[i]), "a row stays the same element");
  await until(() => vault.items.every(({ made, file }) => scores(root)[order.indexOf(file.path)] === `${made.before} → ${made.after}`), "the falls");
  assert.ok(!/delve|leverage/.test(app.files["work/bad.md"]));
  await press(root, "Undo all");
  await ended(vault);
  assert.strictEqual(says(root), "Put back 2 notes.");
  assert.deepStrictEqual({ ...app.files }, VAULT);
  assert.ok(!(WAY in app.stored));
  await until(() => scores(root).join() === before.join(), "the scores to come back");
  await press(root, "Done");
  assert.strictEqual(says(root), null);
});

test("a note that starts with a byte order mark is chopped, keeps the mark, and comes back the same", async (t) => {
  const files = { "work/marked.md": `\uFEFF${SLOP}` };
  const loaded = await load(t, files);
  const { app, root, vault } = loaded;
  await (await review(loaded)).button.click();
  await ended(vault);
  assert.match(says(root), /^Chopped \d+ tells in 1 note\./);
  assert.ok(app.files["work/marked.md"].startsWith("\uFEFFThe cat"));
  assert.ok(!/delve|leverage/.test(app.files["work/marked.md"]));
  await press(root, "Undo all");
  await ended(vault);
  assert.deepStrictEqual({ ...app.files }, files);
});

test("choices: a change, a whole note and back, and only what is ticked is made", async (t) => {
  const loaded = await load(t, VAULT);
  const { app, vault } = loaded;
  const modal = await review(loaded);
  const [bad, some] = modal.batch.items;
  const count = () => modal.button.textContent.match(/\d+/g).map(Number);
  const [all] = count();
  assert.match(modal.rows[0].score.textContent, /^\d+ → \d+$/);
  tick(modal.pane.querySelector("ul input"));
  assert.deepStrictEqual(count(), [all - 1, 2]);
  assert.match(modal.rows[0].score.textContent, /^\d+$/, "the second score would be a guess");
  assert.strictEqual(modal.rows[0].box.indeterminate, true);
  tick(modal.rows[0].box);
  const left = bad.ticked.filter(Boolean).length;
  assert.strictEqual(left === 0 || left === bad.ticked.length, true);
  if (left > 0) tick(modal.rows[0].box);
  assert.deepStrictEqual(count(), [some.ticked.length, 1]);
  tick(modal.rows[1].box);
  assert.strictEqual(modal.button.textContent, "Nothing to chop");
  assert.strictEqual(modal.button.disabled, true);
  tick(modal.rows[1].box);
  await modal.button.click();
  await ended(vault);
  assert.strictEqual(app.files["work/bad.md"], VAULT["work/bad.md"]);
  assert.notStrictEqual(app.files["work/some.md"], VAULT["work/some.md"]);
  assert.deepStrictEqual(vault.last.paths(), ["work/some.md"]);
});

test("the arrows go between the notes and their changes", async (t) => {
  const modal = await review(await load(t, VAULT));
  const key = (name) => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  modal.rows[0].box.focus();
  key("ArrowDown");
  assert.strictEqual(document.activeElement, modal.rows[1].box);
  assert.strictEqual(modal.at, modal.batch.items[1]);
  assert.strictEqual(modal.unseen.textContent, "");
  key("ArrowRight");
  assert.strictEqual(document.activeElement, modal.stops()[0]);
  key("ArrowDown");
  assert.strictEqual(document.activeElement, modal.stops()[1]);
  key("ArrowLeft");
  assert.strictEqual(document.activeElement, modal.rows[1].box);
});

test("a note that changes during the review is planned again, and one that changes after is left alone and can join", async (t) => {
  const loaded = await load(t, VAULT);
  const { app, root, vault } = loaded;
  const modal = await review(loaded);
  tick(modal.pane.querySelector("ul input"));
  app.files["work/bad.md"] += "We utilize it.";
  app.trigger("modify", app.file("work/bad.md"));
  await until(() => modal.batch.items[0].plan.text === app.files["work/bad.md"] && /^Chop /.test(modal.button.textContent), "the new plan");
  assert.strictEqual(modal.batch.items[0].ticked[0], false);
  // This edit is one nobody told the window about.
  const mine = `${app.files["work/bad.md"]} Mine.`;
  app.files["work/bad.md"] = mine;
  await modal.button.click();
  await ended(vault);
  assert.strictEqual(app.files["work/bad.md"], mine);
  assert.match(says(root), /in 1 note\. Its score went .* 1 note changed since you reviewed it, so it was left alone\.$/);
  await press(root, "Review it again");
  const again = obsidian.opened;
  await until(() => /^Chop /.test(again.button.textContent), "the second review");
  await again.button.click();
  await ended(vault);
  assert.match(says(root), /in 2 notes\./);
  assert.deepStrictEqual(vault.last.paths().sort(), ["work/bad.md", "work/some.md"]);
  await press(root, "Undo all");
  await ended(vault);
  assert.deepStrictEqual({ ...app.files }, { ...VAULT, "work/bad.md": mine });
});

test("when the way back cannot be saved nothing is chopped, and a run that changes nothing keeps the old one", async (t) => {
  const loaded = await load(t, VAULT);
  const { app, root, vault } = loaded;
  const { write } = app.vault.adapter;
  let modal = await review(loaded);
  app.vault.adapter.write = async (to, text) => {
    if (to.includes("last-chop")) throw new Error("the disk is full");
    return write(to, text);
  };
  await modal.button.click();
  await ended(vault);
  assert.strictEqual(says(root), "Nothing was chopped, because the way back could not be saved: the disk is full");
  assert.deepStrictEqual({ ...app.files }, VAULT);
  app.vault.adapter.write = write;
  await press(root, "Done");
  tick(boxes(root)[0]);
  await press(root, "Review and chop");
  modal = obsidian.opened;
  await until(() => /^Chop /.test(modal.button.textContent), "the plans");
  await modal.button.click();
  await ended(vault);
  await press(root, "Done");
  assert.deepStrictEqual(vault.last.paths(), ["work/bad.md"]);
  assert.match(says(root), /^Last vault chop: 1 note, /);
  assert.deepStrictEqual(labels(root), ["Show changes", "Undo all", "Forget it"]);
  tick(boxes(root).find((b, i) => names(root)[i] === "work/some.md"));
  await press(root, "Review and chop");
  modal = obsidian.opened;
  await until(() => /^Chop /.test(modal.button.textContent), "the plans");
  assert.match(modal.contentEl.querySelector(".slop-chop-kept").textContent, /The way back from your vault chop of .* goes when you chop\.$/);
  app.files["work/some.md"] += " Mine.";
  await modal.button.click();
  await ended(vault);
  assert.match(says(root), /^Nothing was chopped\. 1 note changed/);
  assert.deepStrictEqual(vault.last.paths(), ["work/bad.md"], "the older way back is still there");
});

test("Stop keeps what is done, and a note turned off since the scan is left alone", async (t) => {
  const loaded = await load(t, { ...VAULT, "off.md": SLOP });
  const { app, plugin, root, vault } = loaded;
  const modal = await review(loaded);
  app.properties("off.md", { "slop-chop": "off" });
  const { process } = app.vault;
  app.vault.process = async (...args) => {
    vault.stop();
    return process(...args);
  };
  await modal.button.click();
  await ended(vault);
  const text = says(root);
  assert.match(text, /in 1 note\./);
  assert.match(text, /Checking is off for 1 note now, so it was left alone\. Stopped with 1 note to go\.$/);
  assert.strictEqual(vault.last.paths().length, 1);
  assert.strictEqual(app.files["off.md"], SLOP);
  await plugin.startScan();
  assert.strictEqual(vault.holds(), false, "a new scan clears the result");
});

test("after a restart the command lists the changes, and puts back one, a note, and the rest", async (t) => {
  const first = await load(t, VAULT);
  await (await review(first)).button.click();
  await ended(first.vault);
  const { app, plugin, vault } = await load(t, first.app.files, { stored: first.app.stored, scan: false });
  const command = plugin.commands.find((c) => c.id === "undo-vault-chop");
  await until(() => command.checkCallback(true), "the command");
  const chopped = { ...app.files };
  command.checkCallback(false);
  const modal = obsidian.opened;
  await until(() => !modal.busy && modal.notes.every((n) => n.state), "the notes");
  assert.deepStrictEqual({ ...app.files }, chopped);
  const back = () => modal.pane.all("ul button");
  const n = back().length;
  for (const el of modal.pane.all(".slop-chop-change-text")) assert.ok(!/\n/.test(el.textContent), "only words of its own line");
  assert.match(modal.pane.all(".slop-chop-change-text")[1].textContent, /^….*(robust|leverage|delve)/);
  await back()[1].click();
  await until(() => !modal.busy, "one change");
  assert.deepStrictEqual(back().map((b) => b.textContent.startsWith("Put back ✓")).slice(0, 3), [false, true, false]);
  await back()[2].click();
  await until(() => !modal.busy, "the next change");
  assert.strictEqual(back().filter((b) => b.disabled).length, 2);
  assert.strictEqual(back().length, n);
  await press(modal.pane, "Undo this note");
  await until(() => !modal.busy, "the note");
  assert.strictEqual(app.files["work/bad.md"], VAULT["work/bad.md"]);
  app.files["work/some.md"] = app.files["work/some.md"].replace("The cat", "My cat");
  modal.close();
  command.checkCallback(false);
  const next = obsidian.opened;
  await until(() => !next.busy && next.notes.every((note) => note.state), "the notes");
  assert.strictEqual(next.notes[0].state, "edited");
  assert.strictEqual(next.all.disabled, true);
  for (const b of next.pane.all("ul button")) assert.strictEqual(b.disabled, false);
  while (next.stops().length > 0) {
    await next.stops()[0].click();
    await until(() => !next.busy, "a change");
  }
  assert.strictEqual(app.files["work/some.md"], VAULT["work/some.md"].replace("The cat", "My cat"));
  assert.strictEqual(vault.last.has(), false);
  assert.strictEqual(command.checkCallback(true), false);
});

test("a note that cannot be written says why in its row, and the rest go on", async (t) => {
  const loaded = await load(t, VAULT);
  const { app, root, vault } = loaded;
  const modal = await review(loaded);
  const { process } = app.vault;
  app.vault.process = async (file, fn) => {
    if (file.path === "work/bad.md") throw new Error("the note is locked");
    return process(file, fn);
  };
  await modal.button.click();
  await ended(vault);
  assert.match(says(root), /in 1 note\. .*1 note could not be chopped\.$/);
  assert.strictEqual(root.querySelector("tbody .slop-chop-problem").textContent, "the note is locked");
  assert.deepStrictEqual(vault.last.paths(), ["work/some.md"]);
});

test("after a run that was broken off, Undo all puts back what was changed and leaves nothing behind", async (t) => {
  const first = await load(t, VAULT);
  const { process } = first.app.vault;
  let n = 0;
  first.app.vault.process = (...args) => (++n === 2 ? new Promise(() => {}) : process(...args));
  await (await review(first)).button.click();
  await until(() => n === 2, "the second note");
  const { app, plugin, vault } = await load(t, first.app.files, { stored: first.app.stored, scan: false });
  await until(() => vault.last.has(), "the way back");
  plugin.commands.find((c) => c.id === "undo-vault-chop").checkCallback(false);
  const modal = obsidian.opened;
  await until(() => !modal.busy && modal.notes.every((note) => note.state), "the notes");
  assert.strictEqual(modal.rows[1].detail.textContent, "As it was");
  await modal.all.click();
  await until(() => !modal.busy, "the undo");
  assert.strictEqual(modal.status.textContent, "Put back 1 note.");
  assert.deepStrictEqual({ ...app.files }, VAULT);
  assert.ok(!(WAY in app.stored));
});
