/* Tests of the meter, by itself and where it is shown. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { LONG, listed, open, until } = require("./panel");
const { Meter, bandOf, filled } = require("../src/meter");

test("the bar fills band by band, with a cap at zero", () => {
  assert.deepStrictEqual([0, 24, 25, 54, 55, 100].map(bandOf), ["low", "low", "mid", "mid", "high", "high"]);
  assert.deepStrictEqual(filled(0), [0, 0, 0]);
  assert.deepStrictEqual(filled(25), [100, 0, 0]);
  assert.deepStrictEqual(filled(48).map(Math.round), [100, 77, 0]);
  assert.deepStrictEqual(filled(100), [100, 100, 100]);
  const { el } = new Meter(document.body, "row").set(0);
  assert.ok(el.classList.contains("is-zero"));
  assert.strictEqual(el.getAttribute("aria-hidden"), "true");
});

test("the panel and the status bar show the meter at the note's score", async (t) => {
  const { plugin, root } = await open(t, `${LONG}We delve into a robust plan and leverage it.`);
  await listed(root, 3);
  const meter = await until(() => root.querySelector(".slop-chop-meter"), "the meter");
  const value = root.querySelector(".slop-chop-value").textContent;
  const band = root.querySelector(".slop-chop-band");
  assert.strictEqual(meter.getAttribute("role"), "meter");
  assert.strictEqual(meter.getAttribute("aria-valuenow"), value);
  assert.strictEqual(meter.getAttribute("aria-valuetext"), `${value} out of 100, ${band.textContent}`);
  const color = `in-${bandOf(Number(value))}`;
  const small = plugin.statusEl.querySelector(".slop-chop-meter");
  for (const el of [meter, band, small]) assert.ok(el.classList.contains(color), el.className);
});

test("a note too short to score has no meter", async (t) => {
  const { plugin, root } = await open(t, "We delve.");
  await listed(root, 1);
  assert.match(root.textContent, /Too short to score\./);
  assert.strictEqual(root.querySelector(".slop-chop-meter"), null);
  assert.strictEqual(plugin.statusEl.querySelector(".slop-chop-meter"), null);
});
