/* Tests of a long note that reads clean but for one part: the panel, the status bar, the glint, and
   the scan. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { button, open, until } = require("./panel");
const { ThreadWorker } = require("./stubs");
const SlopChop = require("../dist/main.js");

const PLAIN = "The kettle is on. Ana left the keys under the blue pot, and the dog 🐈 has been fed. Bring the ladder back on Friday, and tell Ben that the gate still sticks.\n\n".repeat(60);
// LEFT is a part whose tells are nearly all left for the writer, so a chop does not clean it.
const LEFT = "It's not just a garden, it's a movement. Whether you're a novice or an expert, there's something for everyone. The result? A place that matters. Let's dive in.\n\n".repeat(10);
const NOTE = PLAIN + LEFT + PLAIN;

// EASY is pages of different tells that a chop cleans.
const EASY = [
  "In order to start, we utilize the robust gate and leverage a myriad of tools. Ana left the keys.",
  "Moreover, we delve into the seamless plan at noon. The dog has been fed, and Ben went home early.",
  "Furthermore, the pivotal shed needs paint. We facilitate the comprehensive move on Friday. Rain fell.",
  "Additionally, we foster a vibrant and holistic group. It's worth noting that the gate still sticks.",
].map((p) => `${p}\n\n`).join("").repeat(25);

// band returns the words on the pill, and reads waits for them.
const band = (root) => root.querySelector(".slop-chop-band")?.textContent;
const reads = (root, words) => until(() => band(root) === words, `${words}, not ${band(root)}`);

test("a clean note with one bad part says so, and Show it goes there and tints it", async (t) => {
  const { cm, plugin, root } = await open(t, NOTE);
  await reads(root, "Mostly clean");
  assert.match(root.textContent, /One part scores \d+\. Show it/);
  assert.ok(root.querySelector(".slop-chop-band").classList.contains("in-low"), "the color stays green");
  assert.match(plugin.statusEl.getAttribute("aria-label"), /^Mostly clean\. One part scores \d+\. \d+ tells\.$/);
  const { worst } = plugin.current.state().score;
  assert.match(NOTE.slice(worst.offset, worst.offset + worst.length), /not just a garden/);
  const point = t.mock.method(plugin.stage, "point");
  await button(root, "Show it").click();
  assert.deepStrictEqual(point.mock.calls[0].arguments.slice(1), [worst.offset, worst.offset + worst.length]);
  await until(() => cm.dom.querySelector(".slop-chop-tint"), "the tint");
  await until(() => !cm.dom.querySelector(".slop-chop-tint"), "the tint to go");
});

test("a note with no bad part says nothing more", async (t) => {
  const { plugin, root } = await open(t, PLAIN);
  await reads(root, "Reads clean");
  assert.doesNotMatch(root.textContent + plugin.statusEl.getAttribute("aria-label"), /One part/);
});

test("a chop that leaves a bad part has no glint, and one that cleans the note has", async (t) => {
  for (const [text, words, glints] of [[EASY, "Reads clean", true], [EASY + LEFT, "Mostly clean", false]]) {
    const { app, plugin, root } = await open(t, text);
    const { panel } = app.revealed.view;
    await until(() => plugin.current.state().status === "ready", "the first answer");
    const { value } = plugin.current.state().score;
    assert.ok(value >= 25, `starts at ${value}`);
    await button(root, "Chop ").click();
    await reads(root, words);
    await until(() => !panel.fall, "the score to settle");
    assert.strictEqual(panel.glinted > 0, glints, words);
  }
});

test("the scan marks a clean note with a bad part, and keeps that over a restart", async (t) => {
  globalThis.Worker = ThreadWorker;
  let stored = {};
  for (let run = 0; run < 2; run++) {
    const plugin = new SlopChop({ welcomed: true });
    const { app } = plugin;
    Object.assign(app.files, { "part.md": NOTE, "plain.md": PLAIN });
    Object.assign(app.stored, stored);
    await plugin.onload();
    t.after(async () => {
      for (const leaf of app.side) await leaf.view.onClose();
      plugin.onunload();
    });
    await plugin.commands.find((c) => c.id === "scan-vault").callback();
    await until(() => !plugin.scan.busy && !plugin.scan.working && plugin.scan.queue.size === 0, "the scan");
    const root = app.side.find((leaf) => leaf.type === "slop-chop-scan").view.contentEl;
    const marks = Object.fromEntries(
      root.all("tbody tr").map((tr) => [tr.querySelector("button").dataset.path, tr.querySelector(".slop-chop-scan-part.is-shown")?.getAttribute("aria-label")]),
    );
    assert.match(marks["part.md"], /^One part scores \d+$/);
    assert.strictEqual(marks["plain.md"], undefined);
    stored = app.stored;
  }
});
