/* Tests of the way back from a vault chop: that it is on disk before a note changes, survives a restart
   and a crash at any point, gives back the same bytes, and never costs anyone what they typed. No engine
   is needed, since the edits are given. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { Editor, MarkdownView, obsidian } = require("./stubs");
const { Chop, applyChanges } = require("../src/chop");
const { Chopper } = require("../src/chopper");
const { Ignores } = require("../src/ignores");
const { FRESH, KEEP_MS, LastChop, STORE } = require("../src/last-chop");

const FOLDER = ".obsidian/plugins/slop-chop";
const SWAPS = { utilize: "use", robust: "solid", "In summary, w": "W", delve: "dig" };
const ONE = "In summary, we utilize a robust plan 😀 for the north beds, and Ana keeps the list of what goes where.\nThey delve into it.\n";
const TWO = "Rosa will utilize the side door until the gate is fixed on Saturday.\n";

// chopOf returns the chop that makes every swap in a text.
function chopOf(text) {
  const edits = [];
  for (const [was, now] of Object.entries(SWAPS)) {
    for (let at = text.indexOf(was); at >= 0; at = text.indexOf(was, at + 1)) edits.push({ start: at, end: at + was.length, text: now });
  }
  return new Chop(text, edits.sort((a, b) => a.start - b.start));
}

// vault returns a vault of closed notes. start opens the plugin's side of it, again after a restart.
function vault(files) {
  const { app } = new obsidian.Plugin();
  Object.assign(app.files, files);
  const ignores = new Ignores({}, () => {});
  const start = async () => {
    const last = new LastChop(app, FOLDER, new Chopper(app, null, null, ignores, () => {}));
    await last.load();
    return last;
  };
  // chop saves the way back and then changes the first notes of the vault, as many as told.
  const chop = async (last, many = Infinity) => {
    const chops = new Map(Object.entries(files).map(([path, text]) => [path, chopOf(text)]));
    await last.begin(chops);
    for (const [path, c] of [...chops].slice(0, many)) app.files[path] = c.text();
  };
  return { app, chop, ignores, start };
}

test("the store is written before a note changes, and holds no whole note", async () => {
  const { app, chop, start } = vault({ "a.md": ONE });
  await chop(await start(), 0);
  assert.strictEqual(app.files["a.md"], ONE);
  const saved = app.stored[`${FOLDER}/${STORE}`];
  assert.strictEqual(JSON.parse(saved).notes["a.md"].edits.length, 4);
  assert.ok(!saved.includes("Ana keeps the list"), "only what is near an edit is kept");
  assert.ok(!(`${FOLDER}/${FRESH}` in app.stored));
});

test("Undo all gives back the same bytes, also after a restart", async () => {
  const files = { "a.md": ONE, "crlf.md": ONE.replace(/\n/g, "\r\n"), "odd.md": `\ud800 utilize \ud83d\r\n\n robust` };
  const { app, chop, start } = vault(files);
  await chop(await start());
  assert.notStrictEqual(app.files["a.md"], ONE);
  const last = await start();
  assert.ok(last.has());
  const { back, edited } = await last.undo();
  assert.deepStrictEqual([back.length, edited.length], [3, 0]);
  assert.deepStrictEqual({ ...app.files }, files);
  assert.strictEqual(last.has(), false);
  assert.deepStrictEqual(Object.keys(app.stored), []);
});

test("after a crash halfway through a run, the changed notes go back and the rest stay", async () => {
  const files = { "a.md": ONE, "b.md": TWO, "c.md": `${TWO}More.` };
  const { app, chop, start } = vault(files);
  await chop(await start(), 1);
  const last = await start();
  assert.deepStrictEqual((await Promise.all(last.paths().map((p) => last.look(p)))).map((l) => l.state), ["chopped", "undone", "undone"]);
  assert.deepStrictEqual((await last.undo()).back, ["a.md"]);
  assert.deepStrictEqual({ ...app.files }, files);
});

test("a crash at any step of a save leaves a way back that works", async () => {
  for (const step of ["write", "read", "exists", "remove", "rename"]) {
    for (const partial of [false, true]) {
      const { app, chop, start } = vault({ "a.md": ONE, "b.md": TWO });
      const last = await start();
      await chop(last);
      const { adapter } = app.vault;
      const kept = { ...adapter };
      // From this step on the app is gone. A write may have got halfway.
      const dead = new Promise(() => {});
      adapter[step] = (path, text) => {
        for (const name of Object.keys(kept)) adapter[name] = () => dead;
        if (partial && step === "write") app.stored[path] = text.slice(0, 40);
        return dead;
      };
      last.putBack("a.md", 0);
      await new Promise((r) => setTimeout(r, 5));
      Object.assign(adapter, kept);
      const next = await start();
      assert.ok(next.has(), `${step} lost the way back`);
      const { back } = await next.undo({ paths: ["b.md"] });
      assert.deepStrictEqual(back, ["b.md"], step);
      for (let i = 0; next.notes.has("a.md") && i < 4; i++) {
        const { changes } = await next.look("a.md");
        const at = changes.findIndex((c) => c.standing);
        if (at < 0) break;
        assert.ok(await next.putBack("a.md", at), step);
      }
      assert.strictEqual(app.files["a.md"], ONE, `${step} ${partial}`);
    }
  }
});

test("when the store cannot be written, nothing is kept of the new chop and the old one still is", async () => {
  const { app, chop, start } = vault({ "a.md": ONE });
  const last = await start();
  await chop(last);
  const { write } = app.vault.adapter;
  app.vault.adapter.write = async () => {
    throw new Error("the disk is full");
  };
  await assert.rejects(last.begin(new Map([["b.md", chopOf(TWO)]])), /the disk is full/);
  assert.deepStrictEqual(last.paths(), ["a.md"]);
  app.vault.adapter.write = async (path, text) => write(path, text.slice(1));
  await assert.rejects(last.begin(new Map([["b.md", chopOf(TWO)]])), /did not read back/);
  assert.deepStrictEqual((await start()).paths(), ["a.md"]);
});

test("a note edited since is left alone, and its edits go back one at a time where the words stand", async () => {
  const { app, chop, start } = vault({ "a.md": ONE, "b.md": TWO });
  await chop(await start());
  const mine = `Mine, 1.\n${app.files["a.md"].replace("They dig into", "They all dig into")}Mine, 2.\n`;
  app.files["a.md"] = mine;
  const last = await start();
  const out = await last.undo();
  assert.deepStrictEqual([out.back, out.edited], [["b.md"], ["a.md"]]);
  assert.strictEqual(app.files["a.md"], mine);
  const { state, changes } = await last.look("a.md");
  assert.strictEqual(state, "edited");
  assert.deepStrictEqual(changes.map((c) => [c.now, c.standing]), [["W", true], ["use", true], ["solid", true], ["dig", false]]);
  assert.strictEqual(await last.putBack("a.md", 3), false);
  assert.strictEqual(app.files["a.md"], mine);
  assert.strictEqual(await last.putBack("a.md", 1), true);
  assert.strictEqual(app.files["a.md"], mine.replace("We use", "We utilize"));
  // The words next to it changed with that, and the others are still found, after a restart too.
  const next = await start();
  assert.deepStrictEqual((await next.look("a.md")).changes.map((c) => [c.now, c.standing]), [["W", true], ["solid", true], ["dig", false]]);
  assert.ok((await next.putBack("a.md", 0)) && (await next.putBack("a.md", 0)));
  assert.strictEqual(app.files["a.md"], mine.replace("We use a solid", "In summary, we utilize a robust"));
});

test("words that stand twice are not guessed at", async () => {
  const { app, chop, start } = vault({ "b.md": TWO });
  const last = await start();
  await chop(last);
  app.files["b.md"] += app.files["b.md"];
  const before = app.files["b.md"];
  assert.deepStrictEqual((await last.look("b.md")).changes.map((c) => c.standing), [false]);
  assert.strictEqual(await last.putBack("b.md", 0), false);
  assert.strictEqual(app.files["b.md"], before);
});

test("after one edit is put back, Undo all still takes out the rest", async () => {
  const { app, chop, start } = vault({ "a.md": ONE });
  const last = await start();
  await chop(last);
  assert.ok(await last.putBack("a.md", 2));
  assert.match(app.files["a.md"], /We use a robust plan/);
  assert.deepStrictEqual((await (await start()).undo()).back, ["a.md"]);
  assert.strictEqual(app.files["a.md"], ONE);
});

test("a note with carriage returns goes back when an editor holds it without them", async () => {
  const text = `Line.\n\n${ONE}${TWO}`;
  const { app, chop, start } = vault({ "a.md": text.replace(/\n/g, "\r\n") });
  const last = await start();
  await chop(last);
  const editor = new Editor(chopOf(text).text());
  app.show(new MarkdownView(app.file("a.md"), editor));
  assert.strictEqual((await last.look("a.md")).state, "chopped");
  assert.deepStrictEqual((await last.undo()).back, ["a.md"]);
  assert.strictEqual(editor.getValue(), text);
  assert.strictEqual(editor.dispatched.length, 1, "one undo step");
});

test("it follows a rename, drops a deleted note, and is gone after seven days", async (t) => {
  const { app, chop, start } = vault({ "x/a.md": ONE, "x/b.md": TWO });
  const last = await start();
  await chop(last);
  for (const name of ["a", "b"]) {
    app.files[`y/${name}.md`] = app.files[`x/${name}.md`];
    delete app.files[`x/${name}.md`];
  }
  await last.rename("x", "y");
  delete app.files["y/b.md"];
  await last.remove("y/b.md");
  assert.deepStrictEqual((await start()).paths(), ["y/a.md"]);
  t.mock.method(Date, "now", () => last.at + KEEP_MS);
  assert.strictEqual(last.has(), false);
  assert.deepStrictEqual((await start()).paths(), []);
  assert.deepStrictEqual(Object.keys(app.stored), []);
});

test("notes with random edits and random typing never lose what was typed", async () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const words = ["utilize", "robust", "delve", "the", "gate", "beds", "\n", "\r\n", "😀", "In summary, we"];
  for (let run = 0; run < 300; run++) {
    const text = Array.from({ length: 5 + random(40) }, () => words[random(words.length)]).join(" ");
    const { app, chop, start } = vault({ "a.md": text });
    if (chopOf(text).edits.length === 0) continue;
    const last = await start();
    await chop(last);
    const at = random(app.files["a.md"].length + 1);
    const typed = random(3) > 0;
    if (typed) app.files["a.md"] = applyChanges(app.files["a.md"], [{ from: at, to: at, insert: "TYPED" }]);
    const { changes } = await last.look("a.md");
    const can = changes.map((c, i) => (c.standing ? i : -1)).filter((i) => i >= 0);
    if (can.length > 0) assert.ok(await last.putBack("a.md", can[random(can.length)]), `run ${run}`);
    await last.undo();
    assert.strictEqual(app.files["a.md"].includes("TYPED"), typed, `run ${run}`);
    if (!typed) assert.strictEqual(app.files["a.md"], text, `run ${run}`);
  }
});
