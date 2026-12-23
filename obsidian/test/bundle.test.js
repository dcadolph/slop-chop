/* Tests of the built plugin, obsidian/dist/main.js, with the real engine in a real thread. Run
   after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { obsidian, notices, shown, Editor, MarkdownView, ThreadWorker } = require("./stubs");

const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));
const CLEAVER = { presets: ["cleaver"], dialect: "", voice: {} };

// open loads the plugin the way the app does. Without a Worker it falls back to this thread.
async function open(t, WorkerClass = ThreadWorker, saved = null) {
  globalThis.Worker = WorkerClass;
  notices.length = shown.length = 0;
  const plugin = new SlopChop({ welcomed: true, ...saved });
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

test("a chop returns the edits that make its text, both scores, and what is left", async (t) => {
  const plugin = await open(t);
  const text = "😀 In summary, we delve into a robust plan that will leverage the team.\n";
  const res = await plugin.engine.check(text, CLEAVER, { fix: true });
  let out = "";
  let last = 0;
  for (const e of res.edits) {
    out += text.slice(last, e.start) + e.text;
    last = e.end;
  }
  assert.strictEqual(out + text.slice(last), res.output);
  assert.notStrictEqual(res.output, text);
  assert.ok(res.after.score.value < res.score.value);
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
  const plugin = await open(t, BlockedWorker);
  t.after(() => delete globalThis.slopCheck);
  assert.strictEqual(plugin.engine.mode, "main");
  for (const text of ["We delve into a robust plan.", "We delve into it again."]) {
    assert.ok((await plugin.engine.check(text, CLEAVER)).findings.length > 0);
  }
  assert.strictEqual(notices.length, 1);
});

test("the command ids people bound hotkeys to are kept", async (t) => {
  const plugin = await open(t, ThreadWorker);
  const ids = plugin.commands.map((c) => c.id);
  assert.ok(ids.includes("chop-note") && ids.includes("chop-selection"));
  assert.ok(plugin instanceof obsidian.Plugin);
});

// SLOPPY is a note with tells in its prose, its headings, its code, and its properties.
const SLOPPY = `---
title: A robust plan
---
# Delve into a robust plan

In summary, we delve into a robust plan — it works. See [[A robust plan#Delve into it|the robust note]].

Leverage the team
---

\`\`\`
a robust; plan
\`\`\`

We utilize it. ^robust-id
`;

// show puts a note in front in an editor.
function show(plugin, text, selections) {
  return plugin.app.show(new MarkdownView({ path: "note.md" }, new Editor(text, selections)));
}

// command runs a command the way the palette does and waits for the chop to finish.
async function command(plugin, id) {
  const { checkCallback, editorCheckCallback } = plugin.commands.find((c) => c.id === id);
  const run = (checking) =>
    checkCallback
      ? checkCallback(checking)
      : editorCheckCallback(checking, plugin.app.front.editor, plugin.app.front);
  if (!run(true)) return false;
  run(false);
  await settled(plugin);
  return true;
}

// settled waits for the chop that is running.
async function settled(plugin) {
  while (plugin.chopper.running) await new Promise((r) => setTimeout(r, 5));
}

// press clicks a button of the last notice by its label.
async function press(label) {
  const button = shown.at(-1).buttons.find((b) => b.textContent === label);
  assert.ok(button, `no ${label} button`);
  await button.click();
}

test("Chop note makes one step of small edits and one undo restores the note", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, SLOPPY);
  assert.ok(await command(plugin, "chop-note"));
  assert.strictEqual(editor.dispatched.length, 1);
  assert.strictEqual(editor.dispatched[0].userEvent, "slop-chop");
  assert.ok(editor.dispatched[0].changes.every((c) => c.to - c.from < 30), "an edit covers too much");
  for (const same of [
    "title: A robust plan\n",
    "# Delve into a robust plan\n",
    "[[A robust plan#Delve into it|",
    "Leverage the team\n---\n",
    "a robust; plan\n",
    " ^robust-id",
  ]) {
    assert.ok(editor.text.includes(same), `${same} changed in ${editor.text}`);
  }
  assert.ok(!editor.text.includes("we delve") && !editor.text.includes("utilize"));
  assert.match(notices.at(-1), /^Chopped \d+ tells\. Slop \d+ → \d+\. \d+ need you\.$/);
  editor.undo();
  assert.strictEqual(editor.text, SLOPPY);
});

test("Undo in the notice restores the note and goes once the note changes", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, SLOPPY);
  await command(plugin, "chop-note");
  assert.strictEqual(shown.at(-1).buttons.length, 2);
  await press("Undo");
  assert.strictEqual(editor.text, SLOPPY);

  await command(plugin, "chop-note");
  const { body } = shown.at(-1);
  const chopped = editor.text;
  editor.type(chopped + "more");
  assert.deepStrictEqual(body.all("button").map((b) => b.textContent), ["Show changes"]);
  await press("Undo");
  assert.strictEqual(editor.text, chopped + "more", "a late undo changed the note");
});

test("Show changes puts one change back, and Undo still takes the rest", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, "We delve into it.\n\nWe utilize a robust tool.\n");
  await command(plugin, "chop-note");
  const chopped = editor.text;
  await press("Show changes");
  const rows = obsidian.opened.contentEl.all("li");
  const row = rows.find((r) => r.all("del")[0].textContent === "utilize");
  assert.ok(row, "utilize is not listed");
  assert.match(row.textContent, /^We utilize/);
  await row.all("button")[0].click();
  assert.strictEqual(editor.text, chopped.replace(row.all("ins")[0].textContent, "utilize"));
  assert.ok(row.all("button")[0].disabled);
  await press("Undo");
  assert.strictEqual(editor.text, "We delve into it.\n\nWe utilize a robust tool.\n");
});

test("Show changes refuses once the note has moved on", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, "We delve into it.\n");
  await command(plugin, "chop-note");
  await press("Show changes");
  editor.type("Something else.");
  const [button] = obsidian.opened.contentEl.all("button");
  await button.click();
  assert.strictEqual(editor.text, "Something else.");
  assert.match(obsidian.opened.contentEl.textContent, /has changed since the chop/);
});

test("Chop selection stays inside the selection and leaves a selected heading", async (t) => {
  const plugin = await open(t);
  const text = "# A robust plan\n\nWe utilize one.\n\nWe utilize two.\n";
  const from = text.indexOf("We utilize two");
  const { editor } = show(plugin, text, [[from + 15, from]]);
  assert.ok(await command(plugin, "chop-selection"));
  assert.strictEqual(editor.text, "# A robust plan\n\nWe utilize one.\n\nWe use two.\n");
  assert.match(notices.at(-1), /^Chopped 1 tell\./);

  editor.selections = [[2, 15]];
  const before = editor.text;
  await command(plugin, "chop-selection");
  assert.strictEqual(editor.text, before);
  assert.match(notices.at(-1), /^Nothing to fix by itself\. 1 needs you\.$/);

  editor.selections = [[4, 4]];
  assert.strictEqual(await command(plugin, "chop-selection"), false, "nothing is selected");
});

test("typing during a chop leaves the note alone", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, SLOPPY);
  const running = command(plugin, "chop-note");
  await new Promise((r) => setImmediate(r));
  editor.type(SLOPPY + "typed");
  await running;
  assert.strictEqual(editor.text, SLOPPY + "typed");
  assert.match(notices.at(-1), /changed during the chop/);
});

test("reading view chops the saved file and can undo it", async (t) => {
  const plugin = await open(t);
  const view = plugin.app.show(new MarkdownView({ path: "note.md" }, new Editor("stale"), "preview"));
  const text = SLOPPY.replaceAll("\n", "\r\n");
  plugin.app.files["note.md"] = text;
  await command(plugin, "chop-note");
  assert.strictEqual(view.editor.text, "stale");
  assert.ok(view.saves > 0);
  assert.ok(!plugin.app.files["note.md"].includes("utilize"));
  await press("Undo");
  assert.strictEqual(plugin.app.files["note.md"], text);
});

test("a clean note, a note of flags, and no note each say so", async (t) => {
  const plugin = await open(t);
  assert.strictEqual(await command(plugin, "chop-note"), false);
  const { editor } = show(plugin, "The dog ran home.\n");
  await command(plugin, "chop-note");
  assert.strictEqual(notices.at(-1), "Nothing to chop.");
  editor.type("# A robust plan\n");
  await command(plugin, "chop-note");
  assert.strictEqual(notices.at(-1), "Nothing to fix by itself. 1 needs you.");
  assert.strictEqual(editor.dispatched.length, 0);
  await press("Show");
  assert.strictEqual(plugin.app.revealed.type, "slop-chop-panel");
});

test("settings saved by 0.55.1 load as they were and still apply", async (t) => {
  const saved = { preset: "plain", showChop: true, offerPaste: true, voiceKeep: "robust\n", voicePrefer: "utilize => employ\nvery", voiceAvoid: "synergy" };
  const plugin = await open(t, ThreadWorker, saved);
  const added = { dialect: "", underline: true, statusBar: true, welcomed: true, alwaysReview: false, excluded: [], ignored: {} };
  assert.deepStrictEqual(plugin.settings, { ...saved, ...added });
  const { editor } = show(plugin, "We utilize a very robust synergy.\n");
  await command(plugin, "chop-note");
  assert.strictEqual(editor.text, "We employ a robust synergy.\n");
});

// page opens the settings page and returns its rows by name once the engine has answered.
async function page(plugin) {
  plugin.tab.display();
  await plugin.choices();
  await new Promise((r) => setImmediate(r));
  return Object.fromEntries(plugin.tab.containerEl.rows.map((row) => [row.name, row]));
}

test("the settings page lists what the engine offers and saves a choice", async (t) => {
  const plugin = await open(t);
  const { Preset, Spelling } = await page(plugin);
  assert.ok(["cleaver", "plain", "procedure"].every((name) => name in Preset.control.options));
  assert.match(Preset.desc, /strongest/);
  await Preset.control.pick("plain");
  assert.match(Preset.desc, /plain English/);
  assert.deepStrictEqual(Object.keys(Spelling.control.options), ["", "american", "british"]);
  await Spelling.control.pick("american");
  assert.strictEqual(plugin.saved.preset, "plain");
  assert.strictEqual(plugin.saved.dialect, "american");
});

test("a preset that is gone stays shown as missing", async (t) => {
  const plugin = await open(t, ThreadWorker, { preset: "gone" });
  const { Preset } = await page(plugin);
  assert.strictEqual(Preset.control.value, "gone");
  assert.strictEqual(Preset.control.options.gone, "gone (missing)");
  assert.match(Preset.desc, /no longer exists/);
});

test("a voice line that cannot be read is named and the rest still count", async (t) => {
  const plugin = await open(t);
  const { Prefer } = await page(plugin);
  await Prefer.control.pick("utilize => employ\n=> nothing\na => b => c");
  const text = plugin.tab.containerEl.textContent;
  assert.match(text, /Line 2 has nothing before the arrow\. Line 3 has more than one arrow\./);
  const { editor } = show(plugin, "We utilize it.");
  await command(plugin, "chop-note");
  assert.strictEqual(editor.text, "We employ it.");
});

// review opens the review window with a command and returns its checkboxes by the text they take out.
async function review(plugin, id = "review-note") {
  assert.ok(await command(plugin, id));
  return boxes();
}

// boxes returns the checkboxes of the open window by the text each takes out.
function boxes() {
  return Object.fromEntries(
    obsidian.opened.contentEl.all("label").map((row) => [row.querySelector("del")?.textContent, row.querySelector("input")]),
  );
}

// tick changes a checkbox the way a click or the space key does.
function tick(box, on) {
  box.checked = on;
  box.dispatchEvent(new window.Event("change"));
}

// until waits for fn to return something, and returns it.
async function until(fn, what) {
  for (let i = 0; i < 500; i++) {
    const got = fn();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`gave up waiting for ${what}`);
}

const TWO = "We utilize it.\n\nThey delve now.\n";

test("Review changes nothing until it is told to, and then only what is ticked", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, TWO);
  const { utilize, delve } = await review(plugin);
  assert.strictEqual(editor.dispatched.length, 0);
  assert.ok(utilize.checked && delve.checked);
  const [button] = obsidian.opened.contentEl.all("button");
  assert.strictEqual(button.textContent, "Chop 2 changes");
  tick(delve, false);
  assert.strictEqual(button.textContent, "Chop 1 change");
  tick(utilize, false);
  assert.ok(button.disabled);
  tick(utilize, true);
  obsidian.opened.keys["Mod+Enter"]();
  await until(() => !obsidian.opened, "the window to close");
  assert.strictEqual(editor.text, "We use it.\n\nThey delve now.\n");
  assert.strictEqual(editor.dispatched.length, 1);
  assert.match(notices.at(-1), /^Chopped 1 tell\.( Slop \d+ → \d+\.)?$/);
  await press("Undo");
  assert.strictEqual(editor.text, TWO);
});

test("a note that changes under a review refreshes the list and keeps the choices", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, TWO);
  tick((await review(plugin)).delve, false);
  const modal = obsidian.opened;
  editor.type("They leverage it.\n\n" + TWO);
  await until(() => /The note changed, so this list was refreshed\./.test(modal.contentEl.textContent), "the refresh");
  await until(() => !modal.busy, "the check");
  assert.deepStrictEqual(Object.values(boxes()).map((b) => b.checked), [true, true, false]);
  await modal.contentEl.all("button")[0].click();
  assert.strictEqual(editor.text, "They use it.\n\nWe use it.\n\nThey delve now.\n");
});

test("a review never writes over a change it did not hear of", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, TWO);
  await review(plugin);
  editor.text = "We utilize that.\n";
  const modal = obsidian.opened;
  await modal.contentEl.all("button")[0].click();
  assert.strictEqual(editor.text, "We utilize that.\n");
  assert.match(modal.contentEl.textContent, /list was refreshed/);
  await modal.contentEl.all("button")[0].click();
  assert.strictEqual(editor.text, "We use that.\n");
});

test("Always review first sends both chops through review, and a selection stays one", async (t) => {
  const plugin = await open(t, ThreadWorker, { alwaysReview: true });
  const { editor } = show(plugin, `# A robust plan\n\n${TWO}`);
  assert.deepStrictEqual(Object.keys(await review(plugin, "chop-note")), ["utilize", "delve"]);
  obsidian.opened.close();
  const from = editor.text.indexOf("They");
  editor.selections = [[from, editor.text.length]];
  assert.deepStrictEqual(Object.keys(await review(plugin, "chop-selection")), ["delve"]);
  editor.type("New.\n\n" + editor.text);
  const modal = obsidian.opened;
  await until(() => /refreshed/.test(modal.contentEl.textContent) && !modal.busy, "the refresh");
  await modal.contentEl.all("button")[0].click();
  assert.strictEqual(editor.text, "New.\n\n# A robust plan\n\nWe utilize it.\n\nThey dig now.\n");
});

test("a review of a note with nothing to fix says so and opens no window", async (t) => {
  const plugin = await open(t);
  show(plugin, "The dog ran home.\n");
  obsidian.opened = null;
  await command(plugin, "review-note");
  assert.strictEqual(notices.at(-1), "Nothing to chop.");
  assert.strictEqual(obsidian.opened, null);
});

test("a preset in the note's properties is used for a chop, and off does not stop one", async (t) => {
  const plugin = await open(t);
  const { editor } = show(plugin, "We utilize a robust plan.\n");
  plugin.app.properties("note.md", { "slop-chop": "Plain" });
  const seen = [];
  const check = plugin.engine.check;
  plugin.engine.check = function (text, settings, options) {
    seen.push(settings.presets);
    return check.call(this, text, settings, options);
  };
  await command(plugin, "chop-note");
  assert.deepStrictEqual(seen[0], ["plain"]);
  editor.undo();
  plugin.app.properties("note.md", { "slop-chop": "off" });
  await command(plugin, "chop-note");
  assert.deepStrictEqual(seen.at(-1), ["cleaver"]);
  assert.strictEqual(editor.text, "We use a solid plan.\n");
});

test("excluded folders are added, refused, and taken out on the settings page", async (t) => {
  const plugin = await open(t);
  plugin.app.folders = ["/", "Work", "Work/Old", "Clips"];
  await page(plugin);
  const lists = () => plugin.tab.containerEl.all("div").filter((d) => d.rows?.[0].name === "Excluded folders")[0];
  const input = () => lists().rows.findLast((r) => r.name === "Excluded folders").control.inputEl;
  assert.deepStrictEqual(input().suggest.getSuggestions("o"), ["Work", "Work/Old"]);
  await input().suggest.selectSuggestion("Work/Old");
  assert.deepStrictEqual(plugin.saved.excluded, ["Work/Old"]);
  const type = (text) => {
    lists().rows.findLast((r) => r.name === "Excluded folders").control.setValue(text);
    input().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    return new Promise((r) => setTimeout(r, 0));
  };
  await type("Nowhere");
  assert.match(lists().textContent, /There is no folder named “Nowhere”/);
  await type("Work/");
  assert.deepStrictEqual(plugin.saved.excluded, ["Work"], "a folder takes the place of those inside it");
  assert.deepStrictEqual(input().suggest.getSuggestions(""), ["Clips"]);
  plugin.app.trigger("rename", { path: "Job" }, "Work");
  assert.deepStrictEqual(plugin.saved.excluded, ["Job"]);
  await lists().rows.findLast((r) => r.name === "Work").control.press();
  assert.ok(!plugin.settings.excluded.includes("Work"));
});

test("Clear all brings the ignored tells back after a confirm", async (t) => {
  const plugin = await open(t);
  plugin.ignores.add("a.md", "We delve.", [{ rule: "word:delve", match: "delve", start: 3, end: 8 }]);
  plugin.ignores.add("b.md", "We delve.", [{ rule: "word:delve", match: "delve", start: 3, end: 8 }]);
  const row = (await page(plugin))["Ignored tells"];
  assert.strictEqual(row.desc, "2 tells in 2 notes.");
  row.control.press();
  const [clear, cancel] = obsidian.opened.contentEl.all("button");
  await cancel.click();
  assert.strictEqual(plugin.ignores.count(), 2);
  row.control.press();
  await obsidian.opened.contentEl.all("button")[0].click();
  assert.ok(clear);
  assert.strictEqual(plugin.ignores.count(), 0);
  assert.deepStrictEqual(plugin.saved.ignored, {});
  assert.strictEqual(row.desc, "None.");
  assert.ok(row.control.disabled);
});
