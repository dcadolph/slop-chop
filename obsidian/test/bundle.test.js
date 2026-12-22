/* Tests of the built plugin, obsidian/dist/main.js, with the real engine in a real thread. Run
   after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { obsidian, notices, ThreadWorker } = require("./stubs");

const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));
const CLEAVER = { presets: ["cleaver"], dialect: "", voice: {} };

// open loads the plugin the way the app does. Without a Worker it falls back to this thread.
async function open(t, WorkerClass) {
  globalThis.Worker = WorkerClass;
  const plugin = new SlopChop();
  await plugin.onload();
  t.after(() => {
    plugin.onunload();
    delete globalThis.Worker;
  });
  await plugin.engine.start();
  return plugin;
}

// assertPlaced checks that every finding's range holds its match.
function assertPlaced(text, findings) {
  for (const f of findings) assert.strictEqual(text.slice(f.start, f.end), f.match, f.rule);
}

// BlockedWorker fails the way a worker does when a security policy refuses it.
class BlockedWorker {
  constructor() {
    throw new Error("refused");
  }
}

test("one check returns findings, reasons, weights, and the score", async (t) => {
  const plugin = await open(t, ThreadWorker);
  assert.strictEqual(plugin.engine.mode, "worker");
  assert.strictEqual(globalThis.slopCheck, undefined, "the engine leaked onto the main thread");
  const text = "We delve into a robust plan;  it works.\n";
  const res = await plugin.engine.check(text, CLEAVER);
  const delve = res.findings.find((f) => f.match.startsWith("delve"));
  assert.ok(delve, "delve was not found");
  assert.ok(delve.weight > 0);
  assert.match(delve.reason, /\.$/);
  assert.ok(res.findings.some((f) => f.weight === 0), "cleanup should carry no weight");
  assert.strictEqual(res.score.words, 8);
  assert.ok(["low", "mid", "high"].includes(res.band));
  assert.strictEqual(res.output, undefined);
  assertPlaced(text, res.findings);
});

test("positions hold beside emoji, accents, curly quotes, and CRLF", async (t) => {
  const plugin = await open(t, ThreadWorker);
  const wide = ["😀", "👩‍👩‍👧", "café", "cafe\u0301", "“quoted”", "日本語", "line\r\n", "\ud800"];
  for (const w of wide) {
    const text = `${w} we delve into ${w} a robust plan — ${w}\r\n${w} and leverage ${w}`;
    const res = await plugin.engine.check(text, CLEAVER, { fix: true });
    const found = res.findings.map((f) => f.match).join("|");
    for (const word of ["delve", "robust", "leverage"]) assert.ok(found.includes(word), `${word} by ${w}`);
    assertPlaced(text.toWellFormed(), res.findings);
    assertPlaced(res.output, res.after.findings);
  }
});

test("a chop returns the text, both scores, and what is left", async (t) => {
  const plugin = await open(t, ThreadWorker);
  const text = "In summary, we delve into a robust plan that will leverage the team.\n";
  const res = await plugin.chop(text);
  assert.strictEqual(res.error, undefined);
  assert.notStrictEqual(res.output, text);
  assert.ok(res.after < res.before, `score went ${res.before} to ${res.after}`);
});

test("settings change the answer, and a bad one is an error", async (t) => {
  const plugin = await open(t, ThreadWorker);
  const matches = async (settings) =>
    (await plugin.engine.check("A robust plan for the colour.", settings)).findings.map((f) => f.match);
  assert.ok((await matches(CLEAVER)).includes("robust"));
  assert.ok(!(await matches({ ...CLEAVER, voice: { keep: ["robust"] } })).includes("robust"));
  assert.ok((await matches({ ...CLEAVER, dialect: "american" })).includes("colour"));
  await assert.rejects(matches({ presets: ["missing"] }), /unknown preset/);
  assert.ok((await matches(CLEAVER)).includes("robust"), "an error must not stop the engine");
});

test("a blocked worker falls back to this thread and says so once", async (t) => {
  notices.length = 0;
  const plugin = await open(t, BlockedWorker);
  t.after(() => delete globalThis.slopCheck);
  assert.strictEqual(plugin.engine.mode, "main");
  const res = await plugin.chop("We delve into a robust plan.");
  assert.strictEqual(res.error, undefined);
  await plugin.chop("We delve into it again.");
  assert.strictEqual(notices.length, 1);
});

test("the command ids people bound hotkeys to are kept", async (t) => {
  const plugin = await open(t, ThreadWorker);
  const ids = plugin.commands.map((c) => c.id);
  assert.ok(ids.includes("chop-note") && ids.includes("chop-selection"));
  assert.ok(plugin instanceof obsidian.Plugin);
});
