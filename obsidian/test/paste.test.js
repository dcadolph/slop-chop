/* Tests of the offer to chop what was pasted. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { undo } = require("@codemirror/commands");
const { LONG, key, open, until } = require("./panel");
const { spotFor } = require("../src/offer");

const SLOP = `${LONG}We utilize a robust plan. In summary, they delve into it. Our journey is a rich tapestry.`;
const MINE = "We utilize my own words here. ";

// PANE is where the pane of a note stands, and SIZE how large the offer is. jsdom lays nothing out.
const PANE = { left: 40, right: 900, top: 50, bottom: 650 };
const SIZE = { width: 260, height: 30 };
// UNDER is where the last pasted words are, unless a test puts them elsewhere.
const UNDER = { left: 300, right: 300, top: 200, bottom: 220 };

const { getBoundingClientRect } = window.Element.prototype;
window.Element.prototype.getBoundingClientRect = function () {
  if (this.classList.contains("slop-chop-offer")) return new window.DOMRect(0, 0, SIZE.width, SIZE.height);
  if (this.classList.contains("cm-scroller")) return new window.DOMRect(PANE.left, PANE.top, PANE.right - PANE.left, PANE.bottom - PANE.top);
  return getBoundingClientRect.call(this);
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// paste puts text into an editor the way the app does.
function paste(cm, insert, from = cm.state.doc.length, to = from) {
  cm.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.paste" });
}

const offer = (cm) => cm.dom.ownerDocument.querySelector(".slop-chop-offer");
// seen reports whether the offer is on show, and spot where.
const seen = (cm) => Boolean(offer(cm)) && !offer(cm).classList.contains("is-unplaced");
const spot = (cm) => [parseFloat(offer(cm).style.left), parseFloat(offer(cm).style.top)];
const text = (cm) => cm.state.doc.toString();
const command = (plugin) => plugin.commands.find((c) => c.id === "chop-last-paste").editorCheckCallback;

// ready opens a note and waits for the engine, since there is no offer before it is up.
async function ready(t, options) {
  const it = await open(t, MINE, options);
  await until(() => it.plugin.engine.mode === "worker", "the engine");
  it.words = { at: UNDER };
  it.cm.coordsAtPos = () => it.words.at;
  return it;
}

// pasted opens a note, pastes into it, and waits for the offer.
async function pasted(t, options) {
  const it = await ready(t, options);
  paste(it.cm, SLOP);
  await until(() => seen(it.cm), "the offer");
  return it;
}

// refused waits long enough for an offer to come, and checks that none does.
async function refused(cm) {
  await wait(400);
  assert.strictEqual(offer(cm), null);
}

test("a paste gets an offer, and its button chops the paste and nothing else, as one undo step", async (t) => {
  const { cm } = await pasted(t, { saved: { showChop: false } });
  assert.match(offer(cm).textContent, /^\d+ tells in what you pasted\.Chop 4$/);
  const [tells, fixes] = offer(cm).textContent.match(/\d+/g).map(Number);
  assert.ok(tells >= fixes);
  assert.strictEqual(text(cm), MINE + SLOP, "an offer changes nothing");
  await offer(cm).querySelector("button").click();
  await until(() => text(cm) !== MINE + SLOP, "the chop");
  assert.strictEqual(offer(cm), null);
  assert.ok(text(cm).startsWith(MINE), "what was there before stays");
  assert.ok(!/robust|delve|In summary/.test(text(cm)));
  undo(cm);
  assert.strictEqual(text(cm), MINE + SLOP);
});

for (const [what, act] of Object.entries({
  "a key": (cm) => cm.contentDOM.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  "a click elsewhere": () => document.body.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true })),
  "a move of the cursor": (cm) => cm.dispatch({ selection: { anchor: 0 } }),
  "typing": (cm) => cm.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" }),
})) {
  test(`the offer goes at ${what}, and the command still knows the paste`, async (t) => {
    const { cm, plugin } = await pasted(t);
    const before = text(cm);
    act(cm);
    assert.strictEqual(offer(cm), null);
    if (what !== "typing") assert.strictEqual(text(cm), before);
    assert.strictEqual(command(plugin)(true, { cm }, null), true);
  });
}

for (const [when, early] of [["before the offer is up", true], ["while the offer is up", false]]) {
  test(`the app setting the same text again ${when} takes nothing away`, async (t) => {
    const { cm, plugin } = early ? await ready(t) : await pasted(t);
    if (early) paste(cm, SLOP);
    cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: text(cm) }, selection: cm.state.selection, userEvent: "set" });
    await until(() => offer(cm), "the offer");
    offer(cm).querySelector("button").click();
    await until(() => !/robust/.test(text(cm)), "the chop");
    assert.ok(text(cm).startsWith(MINE), "what was there before stays");
    assert.strictEqual(plugin.chopper.running, false);
  });
}

test("the app setting another text takes the offer down", async (t) => {
  const { cm } = await pasted(t);
  cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: `${text(cm)} More.` }, userEvent: "set" });
  assert.strictEqual(offer(cm), null);
});

test("a modifier key and a click on the offer leave it up", async (t) => {
  const { cm } = await pasted(t);
  cm.contentDOM.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Meta", bubbles: true }));
  offer(cm).querySelector("span").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  assert.ok(offer(cm));
});

test("the offer goes under the last words, inside the pane, or to its bottom edge", () => {
  const where = (at, more) => {
    const { left, top } = spotFor({ pane: PANE, at, text: 100, bar: null, ...SIZE, ...more }) || {};
    return [left, top];
  };
  assert.deepStrictEqual(where(UNDER), [300, 224]);
  assert.deepStrictEqual(where({ ...UNDER, left: 780 }), [616, 224], "a full line moves it left");
  assert.deepStrictEqual(where({ ...UNDER, top: 625, bottom: 645 }), [300, 591], "no room below puts it above");
  const edge = [100, 612];
  assert.deepStrictEqual(where(null), edge, "not laid out");
  assert.deepStrictEqual(where({ ...UNDER, top: 700, bottom: 720 }), edge, "below the pane");
  assert.deepStrictEqual(where({ ...UNDER, top: 10, bottom: 30 }), edge, "above the pane");
  const bar = { left: 300, right: 900, top: 626, bottom: 650 };
  assert.deepStrictEqual(where(null, { bar }), [100, 588], "clear of the status bar");
  assert.deepStrictEqual(where(null, { bar: { ...bar, left: 500 } }), edge, "a status bar beside it");
  const narrow = { ...PANE, right: 320 };
  assert.deepStrictEqual(where(null, { pane: narrow }), [40, 612]);
  assert.deepStrictEqual(where(null, { pane: { ...PANE, right: 200 } }), [undefined, undefined], "too narrow");
  assert.deepStrictEqual(where(null, { pane: { ...PANE, bottom: 70 } }), [undefined, undefined], "too low");
});

test("the offer follows the last words as the note scrolls, and there is only ever one", async (t) => {
  const { cm, words } = await pasted(t);
  const scroll = () => cm.scrollDOM.dispatchEvent(new window.Event("scroll"));
  assert.deepStrictEqual(spot(cm), [300, 224]);
  words.at = null;
  scroll();
  await until(() => spot(cm)[1] === 612, "the bottom edge");
  words.at = { ...UNDER, top: 400, bottom: 420 };
  scroll();
  await until(() => spot(cm)[1] === 424, "the place under the words");
  assert.strictEqual(document.querySelectorAll(".slop-chop-offer").length, 1);
});

test("the offer stays put under the pointer, and catches up when the pointer leaves", async (t) => {
  const { cm, words } = await pasted(t);
  offer(cm).dispatchEvent(new window.MouseEvent("mouseenter"));
  words.at = { ...UNDER, top: 400, bottom: 420 };
  cm.scrollDOM.dispatchEvent(new window.Event("scroll"));
  await wait(100);
  assert.deepStrictEqual(spot(cm), [300, 224]);
  offer(cm).dispatchEvent(new window.MouseEvent("mouseleave"));
  await until(() => spot(cm)[1] === 424, "the new place");
});

test("a click with the last words out of sight chops the whole paste, as one undo step", async (t) => {
  const { cm, words } = await ready(t);
  words.at = null;
  paste(cm, SLOP);
  await until(() => seen(cm), "the offer");
  offer(cm).querySelector("button").click();
  await until(() => !/robust|delve|In summary/.test(text(cm)), "the chop");
  undo(cm);
  assert.strictEqual(text(cm), MINE + SLOP);
});

// clocked keeps every timer of the offer in a list instead of running it, and sets the time by hand.
function clocked(t) {
  const real = { set: window.setTimeout, clear: window.clearTimeout, now: Date.now };
  const it = { timers: [], now: 0 };
  window.setTimeout = (fn, ms, ...args) => {
    if (ms < 6000 || ms > 10000) return real.set.call(window, fn, ms, ...args);
    const timer = { fn, ms };
    it.timers.push(timer);
    return timer;
  };
  window.clearTimeout = (timer) => {
    if (it.timers.includes(timer)) it.timers.splice(it.timers.indexOf(timer), 1);
    else real.clear.call(window, timer);
  };
  Date.now = () => it.now;
  t.after(() => {
    window.setTimeout = real.set;
    window.clearTimeout = real.clear;
    Date.now = real.now;
  });
  return it;
}

test("the offer goes after ten seconds in sight, not counting the pointer on it or a hidden window", async (t) => {
  const { cm } = await ready(t);
  const clock = clocked(t);
  t.after(() => delete document.hidden);
  const hide = (isHidden) => {
    Object.defineProperty(document, "hidden", { value: isHidden, configurable: true });
    document.dispatchEvent(new window.Event("visibilitychange"));
  };
  const left = () => clock.timers.map(({ ms }) => ms);
  paste(cm, SLOP);
  await until(() => seen(cm), "the offer");
  assert.deepStrictEqual(left(), [10000]);
  clock.now = 1000;
  offer(cm).dispatchEvent(new window.MouseEvent("mouseenter"));
  assert.deepStrictEqual(left(), []);
  clock.now = 60000;
  offer(cm).dispatchEvent(new window.MouseEvent("mouseleave"));
  assert.deepStrictEqual(left(), [9000]);
  clock.now = 62000;
  hide(true);
  assert.deepStrictEqual(left(), []);
  clock.now = 90000;
  hide(false);
  assert.deepStrictEqual(left(), [7000]);
  clock.timers[0].fn();
  assert.strictEqual(offer(cm), null);
});

test("an offer with no room does not show or run its time, and gets all of it once there is room", async (t) => {
  const { cm } = await ready(t);
  const clock = clocked(t);
  const { bottom } = PANE;
  t.after(() => (PANE.bottom = bottom));
  PANE.bottom = PANE.top + 20;
  paste(cm, SLOP);
  await until(() => offer(cm), "the offer");
  await wait(100);
  assert.strictEqual(seen(cm), false);
  assert.strictEqual(clock.timers.length, 0);
  clock.now = 3000;
  PANE.bottom = bottom;
  cm.scrollDOM.dispatchEvent(new window.Event("scroll"));
  await until(() => seen(cm), "the offer in sight");
  assert.deepStrictEqual(clock.timers.map(({ ms }) => ms), [10000]);
});

test("the offer goes when another note comes in front of its pane", async (t) => {
  const { cm, plugin } = await pasted(t);
  const { right } = PANE;
  t.after(() => (PANE.right = right));
  PANE.right = PANE.left;
  cm.scrollDOM.dispatchEvent(new window.Event("scroll"));
  await until(() => !offer(cm), "the end of the offer");
  assert.strictEqual(command(plugin)(true, { cm }, null), true);
});

test("the offer never takes the keyboard", async (t) => {
  const { cm } = await ready(t);
  cm.focus();
  const front = document.activeElement;
  paste(cm, SLOP);
  await until(() => seen(cm), "the offer");
  const press = new window.MouseEvent("mousedown", { bubbles: true, cancelable: true });
  offer(cm).querySelector("button").dispatchEvent(press);
  assert.strictEqual(press.defaultPrevented, true);
  assert.strictEqual(document.activeElement, front);
});

test("the command chops the paste where it stands now, and goes when the paste is gone", async (t) => {
  const { app, cm, plugin } = await pasted(t, { saved: { showChop: false } });
  cm.dispatch({ changes: { from: 0, insert: "We utilize more. " }, userEvent: "input.type" });
  cm.dispatch({ changes: { from: cm.state.doc.length, insert: " We utilize it after." }, userEvent: "input.type" });
  command(plugin)(false, { cm }, app.front);
  await until(() => !/robust/.test(text(cm)), "the chop");
  assert.ok(text(cm).startsWith(`We utilize more. ${MINE}`));
  assert.ok(text(cm).endsWith(" We utilize it after."));
  cm.dispatch({ changes: { from: 0, to: cm.state.doc.length } });
  assert.strictEqual(command(plugin)(true, { cm }, app.front), false);
});

test("no offer for a short paste, one with little to fix, code, properties, or typing", async (t) => {
  const { cm, note } = await ready(t);
  paste(cm, "We utilize a robust plan and delve into it.");
  await refused(cm);
  paste(cm, `${LONG}We utilize a robust plan.`);
  await refused(cm);
  cm.dispatch({ changes: { from: 0, insert: SLOP }, userEvent: "input.type" });
  await refused(cm);
  const code = note("Text.\n\n```\n\n```\n", "code.md");
  paste(code, SLOP, 11);
  await refused(code);
  const props = note("---\nabout: \n---\nText.\n", "props.md");
  paste(props, SLOP, 11);
  await refused(props);
});

test("no offer with the setting off, or in a note that is turned off", async (t) => {
  const off = await ready(t, { saved: { offerPaste: false } });
  paste(off.cm, SLOP);
  await refused(off.cm);
  const { app, cm } = await ready(t);
  app.properties("note.md", { "slop-chop": "off" });
  paste(cm, SLOP);
  await refused(cm);
});

test("someone who goes on typing before the count is done gets no offer", async (t) => {
  const { cm } = await ready(t);
  paste(cm, SLOP);
  cm.focus();
  await key("a");
  await refused(cm);
});

test("with Always review first the button opens the list", async (t) => {
  const { cm } = await pasted(t, { saved: { alwaysReview: true } });
  const before = text(cm);
  await offer(cm).querySelector("button").click();
  const { obsidian } = require("./stubs");
  await until(() => obsidian.opened && obsidian.opened.plan, "the review");
  assert.strictEqual(text(cm), before);
  obsidian.opened.close();
});
