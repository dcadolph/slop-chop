/* Tests of the marks, the popover, live checking, and ignored tells, in real CodeMirror editors
   with the built engine's own findings. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { obsidian, notices, shown, ThreadWorker, until } = require("./stubs");
const { EditorState } = require("@codemirror/state");
const { EditorView } = require("@codemirror/view");
const { history, undo } = require("@codemirror/commands");
const { Ignores, sentences } = require("../src/ignores");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// open loads the plugin and returns it with a function that opens an editor on a note.
async function open(t, saved = null) {
  globalThis.Worker = ThreadWorker;
  notices.length = shown.length = 0;
  const plugin = new SlopChop({ welcomed: true, ...saved });
  await plugin.onload();
  await plugin.engine.start();
  const views = [];
  t.after(() => {
    views.forEach((v) => v.destroy());
    plugin.onunload();
  });
  const edit = (doc, file = { path: "note.md" }) => {
    const info = obsidian.editorInfoField.init(() => ({ file }));
    const state = EditorState.create({ doc, extensions: [info, history(), plugin.extension] });
    const view = new EditorView({ state, parent: document.body });
    views.push(view);
    return view;
  };
  return { plugin, edit };
}

// marked returns the underlined text of a view, once there is as much of it as asked.
async function marked(view, want = 1) {
  await until(() => marksOf(view).length >= want, `${want} underlines`);
  return marksOf(view).map((el) => el.textContent);
}

// marksOf returns the underlines of a view.
function marksOf(view) {
  return view.dom.all(".slop-chop-mark");
}

// run runs an editor command with the cursor at a place in the text.
function run(plugin, view, id, at) {
  if (at !== undefined) view.dispatch({ selection: { anchor: at } });
  const editor = { cm: view, listSelections: () => [] };
  const command = plugin.commands.find((c) => c.id === id);
  if (!command.editorCheckCallback(true, editor)) return false;
  command.editorCheckCallback(false, editor);
  return true;
}

// press clicks a popover button by the start of its label.
async function press(view, label) {
  const button = view.dom.ownerDocument.body.all(".slop-chop-popover button").find((b) => b.textContent.startsWith(label));
  assert.ok(button, `no ${label} button`);
  await button.click();
}

const popover = (view) => view.dom.querySelector(".slop-chop-popover");

test("tells are underlined by kind, and cleanup, code, and properties are not", async (t) => {
  const { edit } = await open(t);
  const view = edit("---\na: robust\n---\n\n😀 We delve;  it is `robust`. It's not just a tool, it's a\u200b movement.\n");
  const texts = await marked(view, 2);
  assert.strictEqual(texts.length, 2);
  assert.strictEqual(texts[0], "delve");
  assert.match(marksOf(view)[0].className, /can-fix/);
  assert.match(marksOf(view)[1].className, /needs-you/);
  assert.match(marksOf(view)[1].textContent, /^It's not/);
});

test("Fix changes one tell with its article, and one undo restores it", async (t) => {
  const { plugin, edit } = await open(t);
  const text = "We found an utilize and a robust plan.";
  const view = edit(text);
  await marked(view, 2);
  assert.ok(run(plugin, view, "explain-tell", text.indexOf("utilize") + 2));
  assert.match(popover(view).textContent, /^utilize → use.+\.FixIgnoreAlways keep “utilize”$/);
  await press(view, "Fix");
  assert.strictEqual(view.state.doc.toString(), "We found a use and a robust plan.");
  assert.strictEqual(popover(view), null);
  undo(view);
  assert.strictEqual(view.state.doc.toString(), text);
});

test("marks move with the text, and an edited one goes at once", async (t) => {
  const { edit } = await open(t);
  const view = edit("We delve into a robust plan.");
  await marked(view, 2);
  view.dispatch({ changes: { from: 0, insert: "Now 😀 " } });
  assert.deepStrictEqual(marksOf(view).map((m) => m.textContent), ["delve", "robust"]);
  const at = view.state.doc.toString().indexOf("delve") + 5;
  view.dispatch({ changes: { from: at, insert: " " } });
  assert.strictEqual(marksOf(view).length, 2, "a space after a word is no edit of it");
  view.dispatch({ changes: { from: at, insert: "s" } });
  assert.deepStrictEqual(marksOf(view).map((m) => m.textContent), ["robust"]);
});

test("the word being typed is marked only once the cursor leaves it", async (t) => {
  const { edit } = await open(t);
  const view = edit("A robust plan to ");
  await marked(view);
  view.focus();
  view.dispatch({ selection: { anchor: 17 } });
  view.dispatch({ changes: { from: 17, insert: "delve" }, selection: { anchor: 22 } });
  await wait(1200);
  assert.deepStrictEqual(await marked(view), ["robust"]);
  view.dispatch({ changes: { from: 22, insert: " in" }, selection: { anchor: 25 } });
  assert.deepStrictEqual(await marked(view, 2), ["robust", "delve"]);
});

test("typing during a check never misplaces a mark", async (t) => {
  const { edit } = await open(t);
  const view = edit("We delve into a robust plan. ".repeat(40));
  for (let i = 0; i < 60; i++) {
    view.dispatch({ changes: { from: (i * 37) % view.state.doc.length, insert: "x " } });
    await wait(i % 10 ? 5 : 620);
    for (const el of marksOf(view)) assert.match(el.textContent, /^(delve|robust)$/);
  }
});

test("two panes on one note share one check", async (t) => {
  const { plugin, edit } = await open(t);
  const file = { path: "note.md" };
  let checks = 0;
  const { check } = plugin.engine;
  plugin.engine.check = (...args) => (checks++, check.apply(plugin.engine, args));
  const [a, b] = [edit("We delve.", file), edit("We delve.", file)];
  assert.deepStrictEqual([await marked(a), await marked(b)], [["delve"], ["delve"]]);
  assert.strictEqual(checks, 1);
});

test("Ignore hides one tell, survives a rename, and holds off a chop", async (t) => {
  const { plugin, edit } = await open(t);
  const text = "We delve here. We delve there.";
  const view = edit(text);
  await marked(view, 2);
  assert.ok(run(plugin, view, "ignore-tell", 4));
  await wait(600);
  assert.strictEqual(marksOf(view).length, 1);
  plugin.ignores.rename("note.md", "new.md");
  const next = edit(text, { path: "new.md" });
  assert.strictEqual((await marked(next)).length, 1);
  plugin.app.files["new.md"] = text;
  await plugin.chopper.chop({ file: { path: "new.md" } });
  assert.strictEqual(plugin.app.files["new.md"], "We delve here. We dig there.");
  assert.strictEqual(plugin.saved.ignored["new.md"].length, 1);
});

test("Always keep adds the word, clears its marks, and can be undone", async (t) => {
  const { plugin, edit } = await open(t, { voiceKeep: "synergy" });
  const view = edit("In summary, we delve. In summary, it is.");
  await marked(view, 3);
  run(plugin, view, "explain-tell", 2);
  assert.match(popover(view).textContent, /^Cut In summary,/);
  await press(view, "Always keep");
  assert.strictEqual(plugin.saved.voiceKeep, "synergy\nin summary,");
  assert.strictEqual(notices.at(-1), "Keeping “in summary,” everywhere.");
  await until(() => marksOf(view).length <= 1, "the kept word to lose its marks");
  assert.deepStrictEqual(await marked(view), ["delve"]);
  await shown.at(-1).buttons[0].click();
  assert.strictEqual(plugin.saved.voiceKeep, "synergy");
});

test("a heading with links to it is not fixed here, and one without is", async (t) => {
  const { plugin, edit } = await open(t);
  const { app } = plugin;
  app.files = { "note.md": "", "other.md": "" };
  app.caches = { "note.md": {}, "other.md": { links: [{ link: "note#Top#A robust plan" }], embeds: [{ link: "note#a robust  plan" }] } };
  for (const text of ["# Top\n\n## A robust plan\n", "Top\n===\n\nA robust plan\n---\n"]) {
    const view = edit(text);
    await marked(view);
    const at = text.indexOf("robust");
    run(plugin, view, "explain-tell", at);
    assert.match(popover(view).textContent, /Linked from 2 places\. Rename it with Obsidian so the links follow\.Ignore/);
    run(plugin, view, "fix-tell", at);
    assert.strictEqual(view.state.doc.toString(), text);
  }
  app.caches["other.md"] = {};
  const view = edit("## A robust plan\n");
  await marked(view);
  run(plugin, view, "fix-tell", 6);
  assert.strictEqual(view.state.doc.toString(), "## A solid plan\n");
  app.caches = {};
  const unread = edit("## A robust plan\n");
  await marked(unread);
  run(plugin, unread, "fix-tell", 6);
  assert.match(notices.at(-1), /^Other notes may link here\./);
});

test("Next tell goes around, and Escape closes the popover and returns to the note", async (t) => {
  const { plugin, edit } = await open(t);
  const view = edit("We delve into a robust plan.");
  await marked(view, 2);
  const stops = [1, 1, 1].map(() => (run(plugin, view, "next-tell"), view.state.selection.main.head));
  assert.deepStrictEqual(stops, [3, 16, 3]);
  run(plugin, view, "explain-tell");
  assert.strictEqual(popover(view).contains(document.activeElement), true);
  const key = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true });
  document.activeElement.dispatchEvent(key);
  assert.strictEqual(popover(view), null);
  assert.ok(view.hasFocus);
});

test("a slow note has its edited paragraph read first", async (t) => {
  const { plugin, edit } = await open(t);
  const view = edit("We delve.\n\nA plan.\n\nThe robust end.");
  await marked(view, 2);
  const [note] = plugin.marker.live.notes.values();
  note.took = 5000;
  view.dispatch({ changes: { from: 18, insert: "\nWe utilize it." } });
  assert.deepStrictEqual(await marked(view, 3), ["delve", "utilize", "robust"]);
  assert.strictEqual(note.took, 5000, "the whole note was read");
});

test("an ignored tell goes when its sentence changes, and not before", () => {
  const notes = {};
  const ignores = new Ignores(notes, () => {});
  const text = "One robust plan. Two robust plans.\nThree";
  assert.deepStrictEqual(sentences(text).map((s) => text.slice(s.from, s.to).trim()), ["One robust plan.", "Two robust plans.", "Three"]);
  const finding = { rule: "replace", match: "robust", start: 4, end: 10 };
  ignores.add("a/n.md", text, [finding]);
  ignores.prune("a/n.md", "Before. " + text);
  assert.strictEqual(ignores.count(), 1);
  ignores.rename("a", "b");
  assert.ok(notes["b/n.md"]);
  ignores.prune("b/n.md", text.replace("One", "A"));
  assert.deepStrictEqual(notes, {});
});
