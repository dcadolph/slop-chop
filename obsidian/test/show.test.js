/* Tests of the chop as it is seen: the strikes, the beat, the tints, the score that falls with them,
   and what ends it. The page has no layout here, so each test says what is on screen. Run after make
   obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { undo } = require("@codemirror/commands");
const { LONG, button, key, listed, open, rows, until } = require("./panel");
const { notices } = require("./stubs");
const { CHOP, FIX, timing } = require("../src/show");

const SLOP = `${LONG}We utilize a robust plan. In summary, they delve into it.`;

// stage opens a note whose text is all on screen, with the panel beside it, and motion as asked.
async function stage(t, text = SLOP, { shown = () => true, still = false, panel = true, saved = null } = {}) {
  window.matchMedia = (query) => ({ matches: still && query.includes("reduced"), addListener() {}, removeListener() {} });
  t.after(() => delete window.matchMedia);
  const it = await open(t, text, { saved });
  it.cm.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 500 });
  it.cm.coordsAtPos = (pos) => (shown(pos) ? { top: 10, bottom: 20 } : { top: 900, bottom: 910 });
  if (panel) {
    Object.defineProperty(it.root, "offsetParent", { value: document.body });
    Object.defineProperty(it.root, "clientWidth", { value: 300 });
  }
  it.struck = () => it.cm.dom.all(".slop-chop-struck").map((el) => el.textContent);
  it.fresh = () => it.cm.dom.all(".slop-chop-fresh").map((el) => el.textContent);
  it.text = () => it.cm.state.doc.toString();
  it.score = () => Number(it.root.querySelector(".slop-chop-value").textContent);
  it.chop = async () => {
    await button(it.root, "Chop").click();
    await until(() => it.text() !== text, "the edits");
  };
  await listed(it.root, 4);
  return it;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("the beat comes on time for any number of strikes", () => {
  const beats = [0, 1, 3, 80].map((n) => timing(n, CHOP).beat);
  assert.deepStrictEqual(beats, [0, 280, 440, 700]);
  assert.deepStrictEqual(timing(3, CHOP).delays, [0, 80, 160]);
  assert.strictEqual(timing(1, FIX).beat, 160);
});

test("a chop strikes the old words, and the new ones, the list, and the score land on one beat", async (t) => {
  const it = await stage(t);
  const { cm, root } = it;
  const before = it.score();
  await it.chop();
  assert.ok(it.text().endsWith("We use a solid plan. They dig into it."), it.text());
  assert.deepStrictEqual(it.struck(), ["utilize", "robust", "In summary, they delve"]);
  assert.deepStrictEqual(it.fresh(), []);
  assert.match(cm.contentDOM.textContent, /We utilize a robust plan\./, "the old words are still in view");
  await wait(50);
  assert.strictEqual(rows(root).length, 4, "the list holds still until the beat");
  assert.strictEqual(it.score(), before);
  assert.ok(button(root, "Chopping…").disabled);
  assert.strictEqual(root.querySelector(".slop-chop-result"), null);

  await until(() => it.struck().length === 0, "the beat");
  assert.ok(it.fresh().includes("use") && it.fresh().includes("solid"), it.fresh().join());
  await until(() => rows(root).length === 0, "the list to empty");
  assert.match(root.querySelector(".slop-chop-result").textContent, /^Chopped \d tells\. Slop \d+ → \d+\.Show changesUndo$/);
  assert.match(it.plugin.statusEl.textContent, new RegExp(`^Slop ${before} → \\d+$`));
  const seen = new Set();
  const after = it.plugin.current.state().score.value;
  await until(() => seen.add(it.score()) && it.score() === after, "the score to land");
  assert.ok(seen.size > 3, `the number only showed ${[...seen]}`);
  assert.ok(notices.length === 0, "the panel says it, so no notice does");
});

test("one undo in the middle of the show gives the exact text back and says nothing", async (t) => {
  const it = await stage(t);
  await it.chop();
  assert.ok(it.struck().length > 0);
  undo(it.cm);
  assert.strictEqual(it.text(), SLOP);
  assert.deepStrictEqual([...it.struck(), ...it.fresh()], []);
  await wait(400);
  assert.strictEqual(it.root.querySelector(".slop-chop-result"), null);
  await listed(it.root, 4);
});

test("typing or a click lands the show in the same frame", async (t) => {
  const it = await stage(t);
  await it.chop();
  it.cm.dispatch({ selection: { anchor: 3 } });
  assert.deepStrictEqual(it.struck(), []);
  assert.ok(it.fresh().includes("use"));
  await until(() => it.root.querySelector(".slop-chop-result"), "the result");
  assert.strictEqual(it.score(), it.plugin.current.state().score.value, "the score jumps");
  it.cm.dispatch({ changes: { from: 0, insert: "So. " } });
  it.app.trigger("editor-change", { getValue: it.text }, it.app.front);
  await until(() => !it.root.querySelector(".slop-chop-result"), "the result to go");
});

test("edits off screen land at once, and with none in view there is no show", async (t) => {
  const some = await stage(t, SLOP, { shown: (pos) => pos < SLOP.indexOf("robust") });
  await some.chop();
  assert.deepStrictEqual(some.struck(), ["utilize"]);
  assert.ok(some.fresh().includes("solid"));
  await until(() => some.struck().length === 0, "the beat");
  assert.ok(some.fresh().includes("use"));
});

test("with nothing in view the beat comes at once", async (t) => {
  const it = await stage(t, SLOP, { shown: () => false });
  await it.chop();
  assert.deepStrictEqual(it.struck(), []);
  await until(() => it.root.querySelector(".slop-chop-result"), "the result");
});

for (const [name, options] of [["reduced motion", { still: true }], ["Show the chop off", { saved: { showChop: false } }]]) {
  test(`${name} puts the words in place at once and steps the score`, async (t) => {
    const it = await stage(t, SLOP, options);
    const before = it.score();
    await it.chop();
    assert.deepStrictEqual(it.struck(), []);
    assert.ok(it.fresh().includes("use"));
    const seen = new Set();
    await until(() => it.root.querySelector(".slop-chop-result"), "the result");
    const after = it.plugin.current.state().score.value;
    await until(() => seen.add(it.score()) && it.score() === after, "the score");
    assert.ok([...seen].every((n) => n === before || n === after), [...seen].join());
  });
}

test("Undo in the panel brings the words back with a tint, and takes the result away", async (t) => {
  const it = await stage(t);
  await it.chop();
  await until(() => it.root.querySelector(".slop-chop-result"), "the result");
  await button(it.root, "Undo").click();
  assert.strictEqual(it.text(), SLOP);
  assert.ok(it.cm.dom.all(".slop-chop-tint.is-back").some((el) => el.textContent === "utilize"));
  await until(() => !it.root.querySelector(".slop-chop-result"), "the result to go");
  await until(() => it.cm.dom.all(".is-back").length === 0, "the tint to go");
  await listed(it.root, 4);
});

test("Fix strikes one tell, and each new one finishes the one before", async (t) => {
  const it = await stage(t);
  it.root.querySelector(".slop-chop-rows .slop-chop-row").focus();
  await key("f");
  assert.deepStrictEqual(it.struck(), ["utilize"]);
  await key("f");
  assert.deepStrictEqual(it.struck(), ["robust"]);
  assert.ok(it.fresh().includes("use"));
  assert.ok(it.text().includes("We use a solid plan."));
  await until(() => it.struck().length === 0, "the beat");
  assert.strictEqual(notices.length, 0);
});

test("without the panel the notice says it, on the beat", async (t) => {
  const it = await stage(t, SLOP, { panel: false });
  await it.chop();
  assert.strictEqual(notices.length, 0);
  await until(() => notices.length > 0, "the notice");
  assert.deepStrictEqual(it.struck(), []);
  assert.match(notices[0], /^Chopped \d tells\./);
});

test("turning the plugin off in the middle leaves the right text and nothing else", async (t) => {
  const it = await stage(t);
  await it.chop();
  const text = it.text();
  it.plugin.stage.close();
  assert.strictEqual(it.text(), text);
  assert.deepStrictEqual([...it.struck(), ...it.fresh()], []);
  assert.strictEqual(it.cm.contentDOM.textContent, text);
});

test("a note closed in the middle says nothing and lets the panel go on", async (t) => {
  const it = await stage(t);
  await it.chop();
  it.cm.destroy();
  await wait(500);
  assert.strictEqual(notices.length, 0);
  assert.strictEqual(it.plugin.current.held, null);
  assert.strictEqual(it.plugin.stage.timers.size, 0);
});
