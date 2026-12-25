/* Tests of one chop as data: putting changes back, mapping ranges, counting, and wording. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { Chop, applyChanges, carryTicks, mover, summary } = require("../src/chop");

// BEFORE and EDITS swap a word, cut one, and add one, beside a character two units wide.
const BEFORE = "😀 delve in, very well.\nend";
const EDITS = [
  { start: 3, end: 8, text: "dig" },
  { start: 13, end: 18, text: "" },
  { start: 24, end: 24, text: "the " },
];

test("every way to put changes back gives the text without them", () => {
  for (let first = 0; first < 8; first++) {
    for (let second = 0; second < 8; second++) {
      const chop = new Chop(BEFORE, EDITS);
      for (const mask of [first, second]) {
        const indexes = [0, 1, 2].filter((i) => mask & (1 << i));
        if (indexes.length === 0) continue;
        const text = applyChanges(chop.text(), chop.reversal(...indexes));
        chop.putBack(...indexes);
        assert.strictEqual(chop.text(), text);
      }
      assert.strictEqual(applyChanges(chop.text(), chop.reversal()), BEFORE);
    }
  }
});

test("a range keeps its text through a chop", () => {
  const chop = new Chop(BEFORE, EDITS);
  assert.strictEqual(chop.text(), "😀 dig in, well.\nthe end");
  const cut = ({ from, to }) => chop.text().slice(from, to);
  assert.strictEqual(cut(chop.after({ from: 3, to: 23 })), "dig in, well.");
  assert.strictEqual(cut(chop.after({ from: 13, to: 23 })), "well.");
  assert.strictEqual(cut(chop.after({ from: 0, to: BEFORE.length })), chop.text());
});

test("a change is shown with whole words around it", () => {
  const text = `${"long ".repeat(20)}delve${" more".repeat(20)}`;
  const [c] = new Chop(text, [{ start: 100, end: 105, text: "dig" }]).describe();
  assert.match(c.left, /^…long .*long $/);
  assert.match(c.right, /^ more .*more…$/);
  const [second] = new Chop("one\ntwo\nthree", [{ start: 4, end: 7, text: "2" }]).describe();
  assert.deepStrictEqual([second.left, second.right], ["", ""]);
});

test("the notice counts right and never shows a score that did not fall", () => {
  const base = { fixed: 12, changed: 14, left: 3, before: 61, after: 8 };
  assert.strictEqual(summary(base), "Chopped 12 tells. Slop\u00a061\u00a0→\u00a08. 3 need you.");
  assert.strictEqual(summary({ ...base, fixed: 1, left: 1 }), "Chopped 1 tell. Slop\u00a061\u00a0→\u00a08. 1 needs you.");
  assert.strictEqual(summary({ ...base, after: 61, left: 0 }), "Chopped 12 tells.");
  assert.strictEqual(summary({ ...base, fixed: 0, changed: 1, after: 70, left: 0 }), "Tidied 1 spot.");
  assert.strictEqual(summary({ ...base, left: 0 }, { where: "below" }), "Chopped 12 tells further down. Slop\u00a061\u00a0→\u00a08.");
  assert.strictEqual(summary({ ...base, fixed: 0, changed: 2, left: 0 }, { where: "above" }), "Tidied 2 spots further up. Slop\u00a061\u00a0→\u00a08.");
  assert.strictEqual(summary({ ...base, after: 40 }, { last: true }), "Chopped 12 tells. Slop\u00a061\u00a0→\u00a040. The last 3 need your words.");
});

test("a range follows its words when the note changes around it", () => {
  const cut = (before, after, word) => {
    const from = before.indexOf(word);
    const moved = mover(before, after)({ from, to: from + word.length });
    return after.slice(moved.from, moved.to);
  };
  assert.strictEqual(cut("one two three", "zero one two three", "two"), "two");
  assert.strictEqual(cut("one two three", "one two three four", "two"), "two");
  assert.strictEqual(cut("one two three", "one 2 three", "one two"), "one 2");
  assert.strictEqual(cut("one two three", "one two three", "two"), "two");
  assert.strictEqual(cut("one two", "", "two"), "");
});

test("a change someone unticked stays unticked where it still stands", () => {
  const plan = { text: "a delve b\nc delve d", edits: [{ start: 2, end: 7, text: "dig" }, { start: 12, end: 17, text: "dig" }] };
  const at = (text) => ({ text, edits: [...text.matchAll(/delve/g)].map((m) => ({ start: m.index, end: m.index + 5, text: "dig" })) });
  assert.deepStrictEqual(carryTicks(plan, [true, false], at("new a delve b\nc delve d")), [true, false]);
  assert.deepStrictEqual(carryTicks(plan, [false, true], at("a delve b\nc delve d delve")), [false, true, true]);
  assert.deepStrictEqual(carryTicks(plan, [true, false], at("a delve b!\nx\nc delve d")), [true, false]);
  assert.deepStrictEqual(carryTicks(plan, [true, false], at("we delve")), [true]);
});
