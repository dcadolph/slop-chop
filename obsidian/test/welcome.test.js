/* Tests of the notice after an install or an update. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { notices, shown, ThreadWorker } = require("./stubs");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const HELLO = "slop-chop now underlines stock phrasing as you write. Hover to see why.";

// load starts the plugin with what was saved before, and waits for the engine.
async function load(t, saved, WorkerClass = ThreadWorker) {
  globalThis.Worker = WorkerClass;
  notices.length = shown.length = 0;
  const plugin = new SlopChop(saved);
  await plugin.onload();
  t.after(() => plugin.onunload());
  await plugin.engine.start();
  await new Promise((r) => setTimeout(r, 20));
  return plugin;
}

test("the notice shows once, ever, and stays until it is clicked", async (t) => {
  const plugin = await load(t, null);
  assert.deepStrictEqual([...notices], [HELLO]);
  assert.strictEqual(shown[0].ms, 0);
  assert.deepStrictEqual(shown[0].buttons.map((b) => b.textContent), ["Got it", "Turn off"]);
  await shown[0].buttons[0].click();
  assert.strictEqual(plugin.settings.underline, true);
  await load(t, plugin.saved);
  assert.deepStrictEqual([...notices], []);
});

test("someone who had the plugin before is told about the scissors, and keeps their settings", async (t) => {
  const plugin = await load(t, { preset: "plain", voiceKeep: "robust" });
  assert.deepStrictEqual([...notices], [`${HELLO} The scissors now open the panel. Chop note is in there, and still a command.`]);
  assert.strictEqual(plugin.saved.preset, "plain");
  assert.strictEqual(plugin.saved.voiceKeep, "robust");
});

test("Turn off turns the underlines off and saves that", async (t) => {
  const plugin = await load(t, null);
  await shown[0].buttons[1].click();
  assert.strictEqual(plugin.saved.underline, false);
  assert.strictEqual(plugin.saved.welcomed, true);
});

test("with underlines off, or no worker for them, the notice waits", async (t) => {
  await load(t, { underline: false });
  assert.deepStrictEqual([...notices], []);
  class Blocked {
    constructor() {
      throw new Error("refused");
    }
  }
  const plugin = await load(t, null, Blocked);
  assert.strictEqual(notices.length, 1);
  assert.match(notices[0], /could not start in the background/);
  assert.strictEqual(plugin.settings.welcomed, false);
});
