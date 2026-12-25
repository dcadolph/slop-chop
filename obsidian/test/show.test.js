/* Tests of the chop as it is seen: the strikes, the beat, the tints, the score that falls with them,
   and what ends it. The page has no layout here, so each test says what is on screen. Run after make
   obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { undo } = require("@codemirror/commands");
const { LONG, button, key, listed, open, rows, until } = require("./panel");
const { notices } = require("./stubs");
const { Chop } = require("../src/chop");
const { CHOP, FIX, timing } = require("../src/show");

const SLOP = `${LONG}We utilize a robust plan. In summary, they delve into it.`;

// STUCK has two tells a chop fixes and then three that need the writer, and scores high after it.
const STUCK = `${LONG}We utilize a robust plan. It's not a tool, it's a way of life. The result? A testament to care.`;

// stage opens a note whose text is all on screen, with the panel beside it, and motion as asked. shown
// says whether a place can be seen, or that it is "above" what can. tells is how many the panel lists.
async function stage(t, text = SLOP, { tells = 4, shown = () => true, still = false, panel = true, saved = null } = {}) {
  window.matchMedia = (query) => ({ matches: still && query.includes("reduced"), addListener() {}, removeListener() {} });
  t.after(() => delete window.matchMedia);
  const it = await open(t, text, { saved });
  it.cm.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: 500 });
  it.cm.coordsAtPos = (pos) => {
    const at = shown(pos);
    if (at === "above") return { top: -20, bottom: -10 };
    return at ? { top: 10, bottom: 20 } : { top: 900, bottom: 910 };
  };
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
  it.result = () => until(() => it.root.querySelector(".slop-chop-result"), "the result");
  await listed(it.root, tells);
  return it;
}

// frames gives the page a clock that moves 16 ms a frame, so a busy machine skips no part of a motion.
// each runs after every frame.
function frames(t, each) {
  const { performance, requestAnimationFrame } = window;
  const real = performance.now;
  let now = real.call(performance);
  performance.now = () => now;
  window.requestAnimationFrame = (fn) =>
    requestAnimationFrame.call(window, () => {
      now += 16;
      fn(now);
      each();
    });
  t.after(() => {
    performance.now = real;
    window.requestAnimationFrame = requestAnimationFrame;
  });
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
  const seen = new Set();
  frames(t, () => seen.add(it.score()));
  await it.chop();
  assert.ok(it.text().endsWith("We use a solid plan. They dig into it."), it.text());
  assert.deepStrictEqual(it.struck(), ["utilize", "robust", "In summary, they delve"]);
  assert.deepStrictEqual(it.fresh(), []);
  assert.match(cm.contentDOM.textContent, /We utilize a robust plan\./, "the old words are still in view");
  await wait(50);
  assert.strictEqual(rows(root).length, 4, "the list holds still until the beat");
  assert.strictEqual(it.score(), before);
  assert.ok(button(root, "Chopping…").disabled);
  assert.ok(!button(root, "Chopping…").hasAttribute("aria-label"), "a tooltip would stay and cover the result");
  assert.strictEqual(root.querySelector(".slop-chop-result"), null);

  await until(() => it.struck().length === 0, "the beat");
  assert.ok(it.fresh().includes("use") && it.fresh().includes("solid"), it.fresh().join());
  await until(() => rows(root).length === 0, "the list to empty");
  assert.match(root.querySelector(".slop-chop-result").textContent, /^Chopped \d tells\. Slop\u00a0\d+\u00a0→\u00a0\d+\.Show changesUndo$/);
  assert.match(it.plugin.statusEl.textContent, new RegExp(`^Slop ${before} → \\d+$`));
  const after = it.plugin.current.state().score.value;
  await until(() => it.score() === after, "the score to land");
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

const MIDDLE = SLOP.indexOf("a robust");
for (const [place, words, shown] of [
  ["below", "further down", () => false],
  ["above", "further up", () => "above"],
  ["on both sides", "elsewhere in the note", (pos) => pos < MIDDLE && "above"],
]) {
  for (const still of [false, true]) {
    test(`with every edit ${place} the panel says so${still ? ", with reduced motion too" : ""}`, async (t) => {
      const it = await stage(t, SLOP, { shown, still });
      await it.chop();
      const result = await it.result();
      assert.match(result.textContent, new RegExp(`^Chopped \\d tells ${words}\\. Slop\u00a0\\d+\u00a0→\u00a0\\d+\\.Show changesUndo$`));
    });
  }
}

test("with one edit in view the panel keeps its usual words", async (t) => {
  const it = await stage(t, SLOP, { shown: (pos) => pos < MIDDLE || "above" });
  await it.chop();
  assert.match((await it.result()).textContent, /^Chopped \d tells\. Slop/);
});

test("a note that still scores high leads to the tells that need the writer", async (t) => {
  const it = await stage(t);
  const chop = new Chop(it.text(), []);
  const labels = () => it.root.all(".slop-chop-result button").map((el) => el.textContent);
  const cases = [
    [0, 24, /4\.$/, []],
    [0, 25, /5\.$/, []],
    [1, 24, /1 needs you\.$/, []],
    [1, 25, /The last one needs your words\.$/, ["Go to it"]],
    [3, 24, /3 need you\.$/, []],
    [3, 25, /The last 3 need your words\.$/, ["Go to the first"]],
  ];
  for (const [left, after, words, go] of cases) {
    const made = { chop, fixed: 12, changed: 12, left, yours: left > 0, before: 90, after };
    it.plugin.chopper.offer({ file: it.app.front.file, is: () => true, editors: () => [] }, made, null);
    await wait(5);
    assert.match(it.root.querySelector(".slop-chop-result p").textContent, words);
    assert.deepStrictEqual(labels(), [...go, "Show changes", "Undo"], `${left} left at ${after}`);
  }
});

test("Go to the first puts the keyboard on a tell that needs the writer, past one that can be fixed", async (t) => {
  const it = await stage(t, STUCK, { tells: 5 });
  it.plugin.current.goToYours();
  assert.strictEqual(it.cm.state.selection.main.head, STUCK.indexOf("It's not"));

  await it.chop();
  const result = await it.result();
  assert.match(result.textContent, /^Chopped 2 tells\. Slop\u00a0\d+\u00a0→\u00a0\d+\. The last 3 need your words\.Go to the firstShow changesUndo$/);
  await button(it.root, "Go to the first").click();
  assert.strictEqual(it.cm.state.selection.main.head, it.text().indexOf("It's not"));
  assert.ok(it.cm.hasFocus);
});

test("one chop asks the engine once, and the panel lists the answer without another check", async (t) => {
  const it = await stage(t);
  const calls = [];
  const { call } = it.plugin.engine;
  it.plugin.engine.call = function (name, request, ...rest) {
    calls.push(`${name} ${request.fix ? "fix" : "read"}`);
    return call.call(this, name, request, ...rest);
  };
  await it.chop();
  await it.result();
  await until(() => rows(it.root).length === 0, "the list to empty");
  await wait(700);
  assert.deepStrictEqual(calls, ["slopCheck fix"]);
});

test("a chop of a selection strikes and changes only what is in it, and one undo takes it back", async (t) => {
  const it = await stage(t);
  const from = SLOP.indexOf("robust");
  it.cm.focus();
  it.cm.dispatch({ selection: { anchor: from, head: SLOP.indexOf(" In summary") } });
  it.plugin.chopper.chop(it.app.front, [{ from, to: SLOP.indexOf(" In summary") }]);
  await until(() => it.text() !== SLOP, "the edits");
  assert.strictEqual(it.text(), SLOP.replace("robust", "solid"));
  assert.deepStrictEqual(it.struck(), ["robust"]);
  await it.result();
  undo(it.cm);
  assert.strictEqual(it.text(), SLOP);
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
