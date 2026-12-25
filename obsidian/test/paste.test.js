/* Tests of the offer to chop what was pasted. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { undo } = require("@codemirror/commands");
const { LONG, key, open, until } = require("./panel");
const { fitted } = require("../src/paste");

const SLOP = `${LONG}We utilize a robust plan. In summary, they delve into it. Our journey is a rich tapestry.`;
const MINE = "We utilize my own words here. ";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// paste puts text into an editor the way the app does.
function paste(cm, insert, from = cm.state.doc.length, to = from) {
  cm.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: "input.paste" });
}

const offer = (cm) => cm.dom.ownerDocument.querySelector(".slop-chop-offer");
const text = (cm) => cm.state.doc.toString();
const command = (plugin) => plugin.commands.find((c) => c.id === "chop-last-paste").editorCheckCallback;

// ready opens a note and waits for the engine, since there is no offer before it is up.
async function ready(t, options) {
  const it = await open(t, MINE, options);
  await until(() => it.plugin.engine.mode === "worker", "the engine");
  return it;
}

// pasted opens a note, pastes into it, and waits for the offer.
async function pasted(t, options) {
  const it = await ready(t, options);
  paste(it.cm, SLOP);
  await until(() => offer(it.cm), "the offer");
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

test("an offer at the end of a full line moves left to stay inside the note", () => {
  const view = { coordsAtPos: () => ({ left: 780, top: 10, bottom: 30 }), scrollDOM: { getBoundingClientRect: () => ({ left: 40, right: 900 }) } };
  assert.strictEqual(fitted(view, { offsetWidth: 260 }, 0).left, 616);
  assert.strictEqual(fitted(view, { offsetWidth: 60 }, 0).left, 780);
  assert.strictEqual(fitted(view, { offsetWidth: 2000 }, 0).left, 40);
});

test("the offer goes after ten seconds", async (t) => {
  const { cm } = await ready(t);
  const real = window.setTimeout.bind(window);
  const late = [];
  window.setTimeout = (fn, ms, ...args) => (ms === 10000 ? late.push(fn) : real(fn, ms, ...args));
  t.after(() => (window.setTimeout = real));
  paste(cm, SLOP);
  await until(() => offer(cm) && late.length === 1, "the offer");
  late[0]();
  assert.strictEqual(offer(cm), null);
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
