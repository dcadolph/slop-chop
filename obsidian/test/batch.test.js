/* Tests of a chop of many notes, over the real engine in a real thread. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { Editor, MarkdownView, ThreadWorker, obsidian } = require("./stubs");
const { Batch } = require("../src/batch");
const { Chopper } = require("../src/chopper");
const { Engine } = require("../src/engine");
const { Ignores } = require("../src/ignores");
const { DEFAULT_SETTINGS, engineSettings } = require("../src/settings");
const runtime = require("../engine/runtime");
const packed = require("../engine/payload");

const SLOP = "In summary, we delve into a robust plan. We utilize `delve` and [[robust]] here.\n";
const OTHER = "They leverage the slope. Rosa checks the taps on Mondays.\n";
const CLEAN = "The kettle is on, and the dog has been fed.\n";

// load returns a batch over a vault of closed notes, and the calls the engine got.
function load(t, files, paths = Object.keys(files)) {
  globalThis.Worker = ThreadWorker;
  const { app } = new obsidian.Plugin();
  Object.assign(app.files, files);
  const engine = new Engine({ runtime, packed });
  t.after(() => engine.close());
  const calls = [];
  const { check } = engine;
  engine.check = (text, settings, options) => {
    calls.push(options);
    return check.call(engine, text, settings, options);
  };
  const ignores = new Ignores({}, () => {});
  const settings = async () => engineSettings(DEFAULT_SETTINGS);
  const chopper = new Chopper(app, engine, settings, ignores, () => {});
  return { app, calls, ignores, batch: new Batch(app, chopper, paths.map(app.file)) };
}

// states returns the state of each note.
const states = (batch) => batch.items.map((item) => item.state);

test("a batch changes nothing until told, and then chops", async (t) => {
  const files = { "a.md": SLOP, "b.md": CLEAN, "c.md": OTHER };
  const { app, batch, calls } = load(t, files);
  const steps = [];
  assert.strictEqual(await batch.plan((item, isDone) => isDone && steps.push(item.file.path)), true);
  assert.deepStrictEqual(steps, ["a.md", "b.md", "c.md"]);
  assert.deepStrictEqual(states(batch), ["ready", "clean", "ready"]);
  assert.deepStrictEqual({ ...app.files }, files);
  await batch.make();
  assert.deepStrictEqual(states(batch), ["chopped", "clean", "chopped"]);
  assert.ok(!/we delve|robust plan|utilize/.test(app.files["a.md"]), app.files["a.md"]);
  assert.match(app.files["a.md"], /`delve` and \[\[robust\]\]/);
  assert.ok(batch.items[0].made.fixed >= 3);
  assert.ok(batch.items[0].made.after < batch.items[0].made.before);
  assert.ok(calls.every((c) => c.priority === 1), "a batch must wait for live checks");
});

test("only the ticked changes are made, and a note with none is left out", async (t) => {
  const { app, batch } = load(t, { "a.md": SLOP, "c.md": OTHER });
  await batch.plan();
  const [a, c] = batch.items;
  a.ticked = a.ticked.map((_, i) => i === a.ticked.length - 1);
  c.ticked = c.ticked.map(() => false);
  await batch.make();
  assert.deepStrictEqual(states(batch), ["chopped", "ready"]);
  assert.strictEqual(a.made.changed, 1);
  assert.match(app.files["a.md"], /we delve into a robust plan/);
  assert.strictEqual(app.files["c.md"], OTHER);
});

test("a note edited after the plan is never written over", async (t) => {
  const { app, batch } = load(t, { "a.md": SLOP, "c.md": OTHER });
  await batch.plan();
  app.files["a.md"] = SLOP + "New line.\n";
  await batch.make();
  assert.deepStrictEqual(states(batch), ["moved", "chopped"]);
  assert.strictEqual(app.files["a.md"], SLOP + "New line.\n");
});

test("a note that changes is planned again and keeps its choices, and one turned off is left out", async (t) => {
  const { app, batch } = load(t, { "a.md": SLOP, "c.md": OTHER });
  await batch.plan();
  const [a, c] = batch.items;
  a.ticked = a.ticked.map((_, i) => i !== 0);
  const n = a.ticked.length;
  app.files["a.md"] = `One more line, and we leverage it.\n${SLOP}`;
  assert.strictEqual(batch.moved({ path: "a.md" }), true);
  assert.strictEqual(batch.moved({ path: "z.md" }), false);
  batch.isOff = (file) => file.path === "c.md";
  c.state = "waiting";
  await batch.plan();
  assert.deepStrictEqual(states(batch), ["ready", "off"]);
  assert.strictEqual(a.ticked.length, n + 1);
  assert.deepStrictEqual(a.ticked.map((on, i) => (on ? -1 : i)).filter((i) => i >= 0), [1]);
});

test("the note someone looks at is planned first, and three failures in a row stop the work", async (t) => {
  const files = Object.fromEntries([..."abcdef"].map((name) => [`${name}.md`, OTHER]));
  const { app, batch } = load(t, files);
  const order = [];
  batch.prefer(batch.items[5]);
  await batch.plan((item, isDone) => {
    if (isDone) order.push(item.file.path);
    if (order.length === 1) batch.prefer(batch.items[2]);
  });
  assert.deepStrictEqual(order, ["f.md", "c.md", "a.md", "b.md", "d.md", "e.md"]);
  app.vault.process = async () => {
    throw new Error("the disk is full");
  };
  assert.strictEqual(await batch.make(), false);
  assert.deepStrictEqual(states(batch), ["failed", "failed", "failed", "ready", "ready", "ready"]);
  assert.strictEqual(batch.problem, "the disk is full");
});

test("a note open in an editor is chopped there, in one undo step", async (t) => {
  const { app, batch } = load(t, { "a.md": SLOP });
  const editor = new Editor(SLOP);
  app.show(new MarkdownView(batch.items[0].file, editor));
  await batch.plan();
  await batch.make();
  assert.strictEqual(editor.dispatched.length, 1);
  assert.strictEqual(app.files["a.md"], SLOP, "the app saves an open note itself");
  editor.undo();
  assert.strictEqual(editor.getValue(), SLOP);
});

test("a note that cannot be read says why, and the rest go on", async (t) => {
  const { app, batch } = load(t, { "a.md": SLOP, "c.md": OTHER });
  const { read } = app.vault;
  app.vault.read = async (file) => {
    if (file.path === "a.md") throw new Error("no such file");
    return read(file);
  };
  await batch.plan();
  assert.deepStrictEqual(states(batch), ["failed", "ready"]);
  assert.strictEqual(batch.items[0].problem, "no such file");
});

test("a cancel keeps what is done, and the rest can go on later", async (t) => {
  const { app, batch } = load(t, { "a.md": SLOP, "c.md": OTHER });
  await batch.plan();
  assert.strictEqual(await batch.make(() => batch.cancel()), false);
  assert.deepStrictEqual(states(batch), ["chopped", "ready"]);
  assert.strictEqual(app.files["c.md"], OTHER);
  assert.strictEqual(await batch.make(), true);
  assert.deepStrictEqual(states(batch), ["chopped", "chopped"]);
});

test("an ignored tell stays in the note and stays ignored", async (t) => {
  const { app, batch, ignores } = load(t, { "a.md": SLOP });
  const start = SLOP.indexOf("robust");
  ignores.add("a.md", SLOP, [{ rule: "replace", match: "robust", start, end: start + 6 }]);
  await batch.plan();
  const known = batch.items[0].plan.shown.length < batch.items[0].plan.found.findings.length;
  assert.ok(known, "the ignored tell must match one the engine finds");
  await batch.make();
  assert.match(app.files["a.md"], /robust plan/);
  assert.strictEqual(ignores.locate("a.md", app.files["a.md"]).length, 1);
});
