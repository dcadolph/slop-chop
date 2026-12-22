/* Tests of the side panel and the status bar, over real CodeMirror editors and the built engine. Run
   after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { obsidian, notices, shown, MarkdownView, ThreadWorker } = require("./stubs");
const { EditorState } = require("@codemirror/state");
const { EditorView } = require("@codemirror/view");
const { history, undo } = require("@codemirror/commands");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const LONG = "The cat sat on the mat and looked out at the rain for a good long time before it went to sleep by the fire in the next room. ";

// until waits for fn to return something, and returns it.
async function until(fn, what) {
  for (let i = 0; i < 500; i++) {
    const got = fn();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`gave up waiting for ${what}`);
}

// open loads the plugin with a note in front and the panel beside it.
async function open(t, text, { saved = null, WorkerClass = ThreadWorker, mode = "source" } = {}) {
  globalThis.Worker = WorkerClass;
  notices.length = shown.length = 0;
  const plugin = new SlopChop(saved);
  const { app } = plugin;
  await plugin.onload();
  const views = [];
  t.after(async () => {
    for (const leaf of app.side) await leaf.view.onClose();
    views.forEach((v) => v.destroy());
    plugin.onunload();
  });
  // note puts a note in front in a real editor.
  const note = (doc, name = "note.md") => {
    const file = { path: name };
    app.files[name] = doc;
    const info = obsidian.editorInfoField.init(() => ({ file }));
    const state = EditorState.create({ doc, extensions: [info, history(), plugin.extension] });
    const cm = new EditorView({ state, parent: document.body });
    views.push(cm);
    app.show(new MarkdownView(file, { cm, getValue: () => cm.state.doc.toString() }, mode));
    app.trigger("file-open", file);
    return cm;
  };
  const cm = text === null ? null : note(text);
  await plugin.ribbon();
  const root = app.revealed.view.contentEl;
  return { plugin, app, cm, note, root };
}

// rows returns the text of the rows of the panel.
const rows = (root) => root.all(".slop-chop-rows .slop-chop-row").map((el) => el.textContent);

// listed waits for the panel to list a number of rows, and returns them.
const listed = (root, n) => until(() => rows(root).length === n && rows(root), `${n} rows, not ${rows(root).join(" | ")}`);

// button finds a button of the panel by the start of its label.
const button = (root, label) => root.all("button").find((b) => b.textContent.startsWith(label));

// key presses a key where the keyboard is.
function key(name) {
  document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  return new Promise((r) => setTimeout(r, 0));
}

test("the panel scores the note and sorts its tells into groups in order", async (t) => {
  const { root } = await open(t, `# A robust plan\n\n${LONG}We utilize it;  then we delve. It's not just a tool, it's a movement.\n`);
  await listed(root, 4);
  assert.deepStrictEqual(root.all("h6").map((h) => h.textContent), ["Can fix 2", "Needs you 2", root.all("h6")[2].textContent]);
  assert.match(root.all("h6")[2].textContent, /^Tidy up \d+$/);
  const [utilize, delve, heading, shape] = rows(root);
  assert.match(utilize, /We utilize it;.* → use$/);
  assert.match(delve, /delve\..* → dig$/);
  assert.match(heading, /^# A robust plan → solidHeading$/);
  assert.match(shape, /It's not just a tool/);
  assert.match(root.textContent, /4 tells in \d+ words/);
  assert.match(root.querySelector(".slop-chop-band").textContent, /^(Reads clean|Mixed|Dense with tells)$/);
  assert.strictEqual(button(root, "Chop").textContent, "Chop 2");
});

test("Tidy up opens on a click, and invisible characters say what they are", async (t) => {
  const { root } = await open(t, `${LONG}It is a\u200b mat;  it is wet.\n`);
  const toggle = await until(() => button(root, "Tidy up"), "the group");
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "false");
  const before = rows(root).length;
  await toggle.click();
  await until(() => rows(root).length > before, "the cleanup rows");
  assert.match(rows(root).join("\n"), /invisible character/);
});

test("the same tell three times is one row that opens to each place", async (t) => {
  const { cm, root } = await open(t, `${LONG}We delve. They delve. You delve. We utilize it.`);
  const [many] = await listed(root, 2);
  assert.strictEqual(many, "delve → dig3 places");
  await button(root, "delve").click();
  await listed(root, 5);
  await button(root, rows(root)[2]).click();
  const { from, to } = cm.state.selection.main;
  assert.strictEqual(from, cm.state.doc.toString().indexOf("They delve") + 5);
  assert.strictEqual(cm.state.sliceDoc(from, to), "delve");
});

test("a click jumps, tints the match, and opens the reason with its buttons", async (t) => {
  const text = `${LONG}We utilize a robust plan.`;
  const { cm, root } = await open(t, text);
  await listed(root, 2);
  const row = root.all(".slop-chop-rows .slop-chop-row")[1];
  row.focus();
  assert.deepStrictEqual(cm.dom.all(".slop-chop-tint").map((el) => el.textContent), ["robust"]);
  await row.click();
  assert.strictEqual(cm.state.sliceDoc(cm.state.selection.main.from, cm.state.selection.main.to), "robust");
  const detail = root.querySelector(".slop-chop-detail");
  assert.match(detail.textContent, /\.FixIgnoreAlways keep “robust”$/);
  await button(detail, "Fix").click();
  assert.strictEqual(cm.state.doc.toString(), text.replace("robust", "solid"));
  await listed(root, 1);
  undo(cm);
  assert.strictEqual(cm.state.doc.toString(), text);
});

test("the list works from the keyboard, and the keyboard stays in it", async (t) => {
  const { plugin, cm, root } = await open(t, `${LONG}We utilize a robust plan. We leverage it. We delve.`);
  await listed(root, 4);
  const on = () => document.activeElement.querySelector(".slop-chop-match")?.textContent;
  root.querySelector(".slop-chop-rows .slop-chop-row").focus();
  assert.strictEqual(on(), "utilize");
  await key("ArrowDown");
  assert.strictEqual(on(), "robust");
  await key("f");
  assert.ok(cm.state.doc.toString().includes("a solid plan"));
  assert.strictEqual(on(), "leverage", "the next row takes over");
  await key("i");
  assert.strictEqual(on(), "delve");
  assert.strictEqual(plugin.ignores.count(), 1);
  await key("ArrowUp");
  await until(() => rows(root).length === 2, "the ignored row to go");
  assert.strictEqual(on(), "utilize");
  assert.strictEqual(root.all('[data-key][tabindex="0"]').length, 1);
  await key("Escape");
  assert.ok(cm.hasFocus);
  assert.strictEqual(cm.dom.all(".slop-chop-tint").length, 0);
});

test("Chop note in the panel chops, and the list and score follow", async (t) => {
  const { cm, plugin, root } = await open(t, `${LONG}We utilize a robust plan.`);
  await listed(root, 2);
  await button(root, "Chop 2").click();
  await until(() => !plugin.chopper.running && /reads clean/.test(root.textContent), "a clean note");
  assert.ok(cm.state.doc.toString().includes("We use a solid plan."));
  assert.match(root.textContent, /Nothing to chop\. This one reads clean\.$/);
  assert.ok(button(root, "Chop 0").disabled);
  assert.strictEqual(plugin.statusEl.textContent, `Slop ${root.querySelector(".slop-chop-value").textContent}`);
});

test("the list is never empty while a check runs", async (t) => {
  const { cm, root } = await open(t, `${LONG}We utilize a robust plan.`);
  await listed(root, 2);
  let least = Infinity;
  let dimmed = false;
  const watch = new window.MutationObserver(() => {
    least = Math.min(least, rows(root).length);
    dimmed ||= Boolean(root.querySelector(".is-checking"));
  });
  watch.observe(root, { childList: true });
  cm.dispatch({ changes: { from: 0, insert: "They delve. " } });
  await listed(root, 3);
  watch.disconnect();
  assert.ok(dimmed);
  assert.strictEqual(least, 2);
});

test("a short note has no score, and the status bar counts tells or hides", async (t) => {
  const { plugin, note, root } = await open(t, "We utilize it.");
  await listed(root, 1);
  assert.match(root.textContent, /Too short to score\./);
  const { statusEl } = plugin;
  assert.deepStrictEqual([statusEl.textContent, statusEl.style.display], ["1 tell", ""]);
  note("The dog ran.", "other.md");
  await until(() => /0 tells in 3 words/.test(root.textContent), "the other note");
  assert.strictEqual(statusEl.style.display, "none");
});

test("with no note in front the panel says so, and the status bar hides", async (t) => {
  const { plugin, root } = await open(t, null);
  await until(() => root.textContent === "Open a note to check it.", "the message");
  assert.strictEqual(plugin.statusEl.style.display, "none");
});

test("the panel lists tells with underlines off, and nothing is checked when nobody looks", async (t) => {
  const off = { underline: false, statusBar: false };
  const { plugin, app, cm, root } = await open(t, "We utilize it.", { saved: off });
  await listed(root, 1);
  assert.strictEqual(cm.dom.all(".slop-chop-mark").length, 0);
  await app.side.pop().view.onClose();
  let checks = 0;
  plugin.engine.check = async () => void checks++;
  cm.dispatch({ changes: { from: 0, insert: "Now " } });
  await new Promise((r) => setTimeout(r, 900));
  assert.strictEqual(checks, 0);
});

test("a check that failed says why, and Try again checks again", async (t) => {
  const { plugin, root } = await open(t, "We utilize it.", { saved: { preset: "gone" } });
  const again = await until(() => button(root, "Try again"), "the button");
  assert.match(root.textContent, /unknown preset.*\.Try again$/i);
  plugin.settings.preset = "cleaver";
  await again.click();
  await listed(root, 1);
});

test("without a worker the panel says checking is off and can still chop", async (t) => {
  class Blocked {
    constructor() {
      throw new Error("refused");
    }
  }
  t.after(() => delete globalThis.slopCheck);
  const { cm, plugin, root } = await open(t, "We utilize it.", { WorkerClass: Blocked });
  await until(() => /Checking as you write is off/.test(root.textContent), "the message");
  await button(root, "Chop note").click();
  await until(() => !plugin.chopper.running && cm.state.doc.toString() === "We use it.", "the chop");
});

test("reading view lists the saved note, fixes it in the file, and jumps by line", async (t) => {
  const text = "One.\r\n\r\nWe utilize a robust plan.\r\n";
  const { app, root } = await open(t, text, { mode: "preview" });
  app.files["note.md"] = text;
  app.trigger("modify", app.front.file);
  await listed(root, 2);
  const row = root.all(".slop-chop-rows .slop-chop-row")[1];
  row.focus();
  await row.click();
  assert.deepStrictEqual(app.front.scrolled, { line: 2 });
  await key("f");
  await listed(root, 1);
  assert.strictEqual(app.files["note.md"], text.replace("robust", "solid"));
});

test("a click on the status bar opens the panel, and the setting takes the item away", async (t) => {
  const { plugin, app, root } = await open(t, `${LONG}We utilize it.`);
  await listed(root, 1);
  assert.match(plugin.statusEl.textContent, /^Slop \d+$/);
  assert.match(plugin.statusEl.getAttribute("aria-label"), /\. 1 tell\.$/);
  app.revealed = null;
  await plugin.statusEl.click();
  assert.strictEqual(app.revealed.type, "slop-chop-panel");
  plugin.settings.statusBar = false;
  await plugin.saveSettings();
  assert.strictEqual(plugin.statusEl.style.display, "none");
});

// toggle runs the command that turns checking of the note on or off, if it can run.
function toggle(plugin) {
  const { checkCallback } = plugin.commands.find((c) => c.id === "toggle-note");
  return checkCallback(true) && checkCallback(false);
}

test("a note turned off has no marks, and Turn on brings them back", async (t) => {
  const { plugin, app, cm, root } = await open(t, `${LONG}We utilize a robust plan.`);
  await listed(root, 2);
  toggle(plugin);
  await until(() => /^Checking is off for this note\.Turn on$/.test(root.textContent), "the message");
  assert.strictEqual(app.caches["note.md"].frontmatter["slop-chop"], "off");
  await until(() => cm.dom.all(".slop-chop-mark").length === 0, "the marks to go");
  assert.deepStrictEqual([plugin.statusEl.textContent, plugin.statusEl.style.display], ["Slop off", ""]);
  let checks = 0;
  const { check } = plugin.engine;
  plugin.engine.check = (...args) => (checks++, check.apply(plugin.engine, args));
  cm.dispatch({ changes: { from: 0, insert: "They delve. " } });
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual(checks, 0);
  await button(root, "Turn on").click();
  await listed(root, 3);
  assert.ok(!("slop-chop" in app.caches["note.md"].frontmatter));
  assert.strictEqual(cm.dom.all(".slop-chop-mark").length, 3);
});

test("an answer that comes after a note is turned off is dropped", async (t) => {
  const { plugin, app, cm, root } = await open(t, `${LONG}We utilize it.`);
  await listed(root, 1);
  // The engine holds its answer until the note is off.
  const { runner } = plugin.engine;
  const { call } = runner;
  let answer;
  const held = new Promise((r) => (answer = r));
  let asked = false;
  runner.call = async (...args) => {
    asked = true;
    const got = await call(...args);
    await held;
    return got;
  };
  plugin.marker.live.recheck();
  await until(() => asked, "a check to run");
  app.properties("note.md", { "slop-chop": false });
  await until(() => cm.dom.all(".slop-chop-mark").length === 0, "the marks to go");
  answer();
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(cm.dom.all(".slop-chop-mark").length, 0);
});

test("a note in an excluded folder is not checked until it moves out", async (t) => {
  const { plugin, app, root } = await open(t, "We utilize it.", { saved: { excluded: ["note"] } });
  await listed(root, 1);
  const { file } = app.front;
  file.path = "note/note.md";
  app.trigger("rename", file, "note.md");
  await until(() => /in an excluded folder/.test(root.textContent), "the message");
  assert.ok(!button(root, "Turn on"));
  assert.strictEqual(toggle(plugin), false);
  file.path = "notes/note.md";
  app.trigger("rename", file, "note/note.md");
  await listed(root, 1);
});

test("a preset in the properties applies, and an unknown one is named", async (t) => {
  const { plugin, app, root } = await open(t, "We utilize it.");
  await listed(root, 1);
  const seen = [];
  const { check } = plugin.engine;
  plugin.engine.check = (text, settings, options) => (seen.push(settings.presets[0]), check.call(plugin.engine, text, settings, options));
  app.properties("note.md", { "slop-chop": "plain" });
  await until(() => seen.includes("plain"), "a check with the preset");
  assert.ok(!/There is no preset/.test(root.textContent));
  app.properties("note.md", { "slop-chop": "gone" });
  await until(() => /There is no preset named “gone”, so this note uses your settings\./.test(root.textContent), "the line");
  await until(() => seen.at(-1) === "cleaver", "a check with the settings");
  app.properties("note.md", { "slop-chop": true });
  await until(() => !/There is no preset/.test(root.textContent), "the line to go");
});

test("reading view follows the property too", async (t) => {
  const { app, root } = await open(t, "We utilize it.", { mode: "preview" });
  await listed(root, 1);
  app.properties("note.md", { "slop-chop": "off" });
  await until(() => /^Checking is off/.test(root.textContent), "the message");
  app.properties("note.md", {});
  await listed(root, 1);
});

test("the Review button in the panel opens the list of changes", async (t) => {
  const { plugin, cm, root } = await open(t, `${LONG}We utilize it.`);
  await listed(root, 1);
  await button(root, "Review").click();
  await until(() => !plugin.chopper.running && obsidian.opened, "the window");
  assert.strictEqual(cm.state.doc.toString(), `${LONG}We utilize it.`);
  await obsidian.opened.contentEl.all("button")[0].click();
  assert.strictEqual(cm.state.doc.toString(), `${LONG}We use it.`);
});
