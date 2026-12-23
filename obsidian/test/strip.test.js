/* Tests of the heat strip: which tells fall in one mark, what a mark looks like and takes clicks on,
   where the strip stands, and how it goes with a chop. The page has no layout here, so each test says
   how tall things are. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { undo } = require("@codemirror/commands");
const { LONG, button, listed, open, until } = require("./panel");
const { gather, labelOf, reached } = require("../src/strip");

const SLOP = `${LONG}\n\nWe utilize a robust plan.\n\nIt's not just a tool, it's a movement.\n\nThey delve into it.`;
const LINE = 20;

// strip opens a note whose lines are all LINE high, in a window that is tall high and wide wide.
async function strip(t, text = SLOP, { tall = 600, wide = 800, bar = 0, saved = null, still = false } = {}) {
  window.matchMedia = (query) => ({ matches: still && query.includes("reduced"), addListener() {}, removeListener() {} });
  t.after(() => delete window.matchMedia);
  const it = await open(t, text, { saved });
  const { cm } = it;
  const lines = cm.state.doc.lines;
  const sizes = { clientHeight: tall, clientWidth: wide - bar, offsetWidth: wide };
  for (const [name, value] of Object.entries(sizes)) Object.defineProperty(cm.scrollDOM, name, { value, configurable: true });
  cm.scrollDOM.getBoundingClientRect = () => ({ top: 0, bottom: tall, left: 0, right: wide });
  Object.defineProperty(cm, "documentTop", { value: 0 });
  // The room the app leaves under the text counts as content and not as text.
  Object.defineProperty(cm, "contentHeight", { get: () => lines * LINE + tall });
  cm.lineBlockAt = (pos) => {
    const line = cm.state.doc.lineAt(pos);
    return { from: line.from, to: line.to, length: line.length, top: (line.number - 1) * LINE, bottom: line.number * LINE, height: LINE, type: 0 };
  };
  cm.coordsAtPos = (pos) => {
    const top = (cm.state.doc.lineAt(pos).number - 1) * LINE;
    return { top, bottom: top + LINE };
  };
  it.marks = () => cm.dom.all(".slop-chop-heat:not(.is-leaving)");
  it.tops = () => it.marks().map((el) => parseFloat(el.style.top) + parseFloat(el.firstChild.style.top));
  it.looks = () => it.marks().map((el) => el.className.replace("slop-chop-heat ", ""));
  it.drawn = (n) => until(() => it.marks().length === n, `${n} marks`);
  return it;
}

// tell returns a tell for the parts that need no editor.
const tell = (text, at, fix = "x") => ({ id: at, text, at, from: at, finding: { replacement: fix } });

test("tells in one row of the strip share a mark, and none falls off its end", () => {
  const rows = gather([tell("a", 0), tell("b", 3), tell("c", 4), tell("d", 99)], (t) => t.at, 40);
  assert.deepStrictEqual(rows.map((r) => [r.top, r.tells.map((t) => t.text).join("")]), [[0, "ab"], [4, "c"], [36, "d"]]);
});

test("a mark takes clicks for 8 pixels, and two that would meet split what is between them", () => {
  const rows = reached([{ top: 0 }, { top: 4 }, { top: 40 }]);
  assert.deepStrictEqual(rows.map((r) => [r.from, r.height]), [[-2, 6], [4, 6], [38, 8]]);
});

test("the label counts every tell and names three phrases at most", () => {
  assert.strictEqual(labelOf([tell("delve", 1)]), "1 tell: delve");
  assert.strictEqual(labelOf([tell("delve", 1), tell("delve", 2), tell("in\nsummary,", 3)]), "3 tells: delve, in summary");
  assert.strictEqual(labelOf(["a", "b", "c", "d"].map(tell)), "4 tells: a, b, c, …");
  assert.ok(labelOf([tell("long ".repeat(40), 1)]).length < 60);
});

test("in a note that fits, each mark sits beside its line and scrolls with it", async (t) => {
  const it = await strip(t);
  await it.drawn(3);
  assert.deepStrictEqual(it.tops(), [48, 88, 128]);
  assert.deepStrictEqual(it.looks(), ["can-fix is-2", "needs-you is-1", "can-fix is-1"]);
  const el = it.cm.dom.querySelector(".slop-chop-strip");
  assert.strictEqual(el.parentNode, it.cm.scrollDOM);
  assert.strictEqual(el.style.right, "12px");
  assert.strictEqual(el.getAttribute("aria-hidden"), "true");
  assert.strictEqual(it.marks()[0].getAttribute("aria-label"), "2 tells: utilize, robust");
});

test("a longer note is scaled to the window, clear of the scroll bar", async (t) => {
  const it = await strip(t, `${"Plain words.\n".repeat(96)}\nWe delve in.\n\nBye.`, { tall: 500, bar: 9 });
  await it.drawn(1);
  const el = it.cm.dom.querySelector(".slop-chop-strip");
  assert.strictEqual(el.parentNode, it.cm.dom);
  assert.deepStrictEqual([el.style.right, el.style.height], ["9px", "500px"]);
  assert.ok(it.tops()[0] >= 480 && it.tops()[0] <= 497, String(it.tops()));
});

test("the strip of a longer note ends above the status bar", async (t) => {
  const bar = document.body.createDiv({ cls: "status-bar" });
  t.after(() => bar.remove());
  bar.getBoundingClientRect = () => ({ top: 473, bottom: 500, height: 27, left: 400, right: 800 });
  const it = await strip(t, `${"Plain words.\n".repeat(96)}\nWe delve in.`, { tall: 500 });
  await it.drawn(1);
  assert.strictEqual(it.cm.dom.querySelector(".slop-chop-strip").style.height, "473px");
  assert.ok(it.tops()[0] <= 470, String(it.tops()));
});

test("a clean note, a narrow window, and underlines off have no marks", async (t) => {
  const clean = await strip(t, LONG);
  await until(() => clean.plugin.current.state().score, "the score");
  assert.strictEqual(clean.cm.dom.querySelector(".slop-chop-strip"), null);
  const narrow = await strip(t);
  narrow.cm.contentDOM.querySelector(".cm-line").getBoundingClientRect = () => ({ right: 790 });
  await listed(narrow.root, 4);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(narrow.marks().length, 0);
  const off = await strip(t, SLOP, { saved: { underline: false } });
  await listed(off.root, 4);
  assert.strictEqual(off.cm.dom.querySelector(".slop-chop-strip"), null);
});

test("a click goes to the first tell of the row, with the keyboard in the note", async (t) => {
  const it = await strip(t);
  await it.drawn(3);
  await it.marks()[0].click();
  assert.strictEqual(it.cm.state.selection.main.head, SLOP.indexOf("utilize"));
  assert.ok(it.cm.hasFocus);
});

test("an ignored tell leaves the strip at once", async (t) => {
  const it = await strip(t);
  await it.drawn(3);
  it.cm.dispatch({ selection: { anchor: SLOP.indexOf("delve") + 1 } });
  it.plugin.marker.commands().find((c) => c.id === "ignore-tell").editorCheckCallback(false, { cm: it.cm });
  await it.drawn(2);
  assert.strictEqual(it.cm.dom.all(".is-leaving").length, 0);
});

test("on a chop the marks stay until the beat, and then what was fixed shrinks", async (t) => {
  const it = await strip(t);
  await it.drawn(3);
  await button(it.root, "Chop").click();
  await until(() => it.cm.dom.querySelector(".slop-chop-struck"), "the strikes");
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(it.marks().length, 3, "the marks hold until the beat");
  await until(() => !it.cm.dom.querySelector(".slop-chop-struck"), "the beat");
  await it.drawn(1);
  assert.deepStrictEqual(it.looks(), ["needs-you is-1"]);
  assert.strictEqual(it.cm.dom.all(".is-leaving").length, 2);
  await until(() => it.cm.dom.all(".slop-chop-heat.is-leaving").length === 0, "the rest to go");
  undo(it.cm);
  await it.drawn(3);
});

test("with reduced motion the marks of what was fixed go at once", async (t) => {
  const it = await strip(t, SLOP, { still: true });
  await it.drawn(3);
  await button(it.root, "Chop").click();
  await it.drawn(1);
  assert.strictEqual(it.cm.dom.all(".slop-chop-heat.is-leaving").length, 0);
});

test("a closed editor takes the strip with it", async (t) => {
  const it = await strip(t);
  await it.drawn(3);
  it.cm.destroy();
  assert.strictEqual(it.cm.dom.querySelector(".slop-chop-strip"), null);
});
