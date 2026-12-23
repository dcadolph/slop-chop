/* Tests of the vault scan, over the built plugin and its engine in a real thread. Run after make
   obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { ThreadWorker } = require("./stubs");
const { until } = require("./panel");
const SlopChop = require(path.join(__dirname, "..", "dist", "main.js"));

const STORE = ".obsidian/plugins/slop-chop/scan.json";
const PLAIN = "The cat sat on the mat and looked out at the rain for a good long time before it went to sleep by the fire in the next room. ";
const SLOP = `${PLAIN}In summary, we delve into a robust plan, and we leverage it. `;

// VAULT is a small vault: one bad note, one clean, one between, and one too short to score.
const VAULT = {
  "clean.md": PLAIN,
  "work/bad.md": SLOP.repeat(3),
  "work/old/some.md": PLAIN.repeat(4) + "We delve.",
  "short.md": "We delve.",
};

// load starts the plugin over a vault. stored is what an earlier run left in the plugin's folder.
async function load(t, files, { saved = null, stored = {}, WorkerClass = ThreadWorker, caches = {} } = {}) {
  globalThis.Worker = WorkerClass;
  const plugin = new SlopChop({ welcomed: true, ...saved });
  const { app } = plugin;
  Object.assign(app.files, files);
  Object.assign(app.stored, stored);
  Object.assign(app.caches, caches);
  await plugin.onload();
  t.after(async () => {
    for (const leaf of app.side) await leaf.view.onClose();
    plugin.onunload();
  });
  // Every check the scan makes is counted by the text it reads.
  const read = [];
  const { check } = plugin.engine;
  plugin.engine.check = (text, settings, options) => {
    read.push({ text, settings, options });
    return check.call(plugin.engine, text, settings, options);
  };
  return { plugin, app, read };
}

// scan runs the command and waits for the end of the scan and its save.
async function scan({ plugin }) {
  await plugin.commands.find((c) => c.id === "scan-vault").callback();
  await rest(plugin);
  return plugin.app.side.find((leaf) => leaf.type === "slop-chop-scan").view.contentEl;
}

// rest waits until the scan has nothing to do.
const rest = (plugin) => until(() => !plugin.scan.busy && !plugin.scan.working && plugin.scan.queue.size === 0, "the scan to end");

// names returns the notes listed, in order.
const names = (root) => root.all("tbody button").map((b) => b.dataset.path);
const line = (root) => root.all(".slop-chop-status")[1].textContent;
const progress = (root) => root.all(".slop-chop-status")[0].textContent;

test("a scan ranks the notes, leaves out short ones, and changes none", async (t) => {
  const vault = await load(t, VAULT);
  const root = await scan(vault);
  assert.deepStrictEqual(names(root), ["work/bad.md", "work/old/some.md", "clean.md"]);
  assert.strictEqual(line(root), "3 notes. 1 under 25 words is left out.");
  assert.deepStrictEqual({ ...vault.app.files }, VAULT);
  const cells = root.all("tbody tr")[0].all("td").slice(1).map((td) => td.textContent);
  const { score, findings } = await vault.plugin.engine.check(VAULT["work/bad.md"], await vault.plugin.engineSettings());
  assert.strictEqual(cells[1], String(score.value));
  const tells = findings.filter((f) => f.weight > 0);
  assert.strictEqual(cells[2], String(tells.filter((f) => f.replacement !== undefined).length));
  assert.strictEqual(cells[3], String(tells.length));
  assert.strictEqual(cells[4], String(score.words));
});

test("the next scan reads only what changed, even after a restart", async (t) => {
  const first = await load(t, VAULT);
  await scan(first);
  assert.strictEqual(first.read.length, 4);
  const next = await load(t, { ...VAULT, "clean.md": SLOP, "new.md": PLAIN }, { stored: first.app.stored });
  next.app.times["clean.md"] = 2;
  const root = await scan(next);
  assert.deepStrictEqual(next.read.map((r) => r.text).sort(), [SLOP, PLAIN].sort());
  assert.strictEqual(names(root).length, 4);
  assert.ok(next.read.every((r) => r.options.priority === 1), "a scan must wait for live checks");
});

test("another preset, voice, spelling, or engine throws the results out", async (t) => {
  const first = await load(t, VAULT);
  await scan(first);
  const changes = [
    (p) => (p.settings.preset = "plain"),
    (p) => (p.settings.voiceKeep = "robust"),
    (p) => (p.settings.dialect = "british"),
    (p) => (p.manifest.version = "1.0.1"),
  ];
  for (const change of changes) {
    const next = await load(t, VAULT, { stored: { ...first.app.stored } });
    change(next.plugin);
    await scan(next);
    assert.strictEqual(next.read.length, 4, String(change));
  }
  const same = await load(t, VAULT, { stored: { ...first.app.stored } });
  await scan(same);
  assert.strictEqual(same.read.length, 0);
});

test("a changed setting empties the list and says a new scan is needed", async (t) => {
  const vault = await load(t, VAULT);
  const root = await scan(vault);
  vault.plugin.settings.voiceKeep = "robust";
  await vault.plugin.saveSettings();
  assert.deepStrictEqual(names(root), []);
  assert.match(line(root), /settings or the rules changed, so 4 notes need a new scan/);
});

test("notes marked off and excluded folders are skipped, and a note's own preset is used", async (t) => {
  const caches = { "clean.md": { frontmatter: { "slop-chop": "off" } }, "short.md": { frontmatter: { "slop-chop": "plain" } } };
  const vault = await load(t, VAULT, { saved: { excluded: ["work/old"] }, caches });
  const root = await scan(vault);
  assert.deepStrictEqual(names(root), ["work/bad.md"]);
  const presets = Object.fromEntries(vault.read.map((r) => [r.text, r.settings.presets[0]]));
  assert.deepStrictEqual(presets, { [VAULT["work/bad.md"]]: "cleaver", [VAULT["short.md"]]: "plain" });
});

test("Cancel keeps what is done, and the next scan does the rest", async (t) => {
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`n${i}.md`, `${SLOP}Note ${i}.`]));
  const vault = await load(t, files);
  const { app, plugin, read } = vault;
  // The fourth note takes until it is let go to read, which holds the scan still.
  const { cachedRead } = app.vault;
  let reads = 0;
  let letGo;
  const held = new Promise((resolve) => (letGo = resolve));
  app.vault.cachedRead = async (file) => {
    if (++reads === 4) await held;
    return cachedRead(file);
  };
  await plugin.commands.find((c) => c.id === "scan-vault").callback();
  const root = app.side[0].view.contentEl;
  const button = root.querySelector(".slop-chop-scan-bar button");
  await until(() => plugin.scan.done === 3, "three notes");
  assert.strictEqual(button.textContent, "Cancel");
  assert.strictEqual(progress(root), "Checking 4 of 12");
  await button.click();
  assert.strictEqual(button.textContent, "Scan again");
  letGo();
  await rest(plugin);
  assert.strictEqual(names(root).length, 3);
  assert.match(line(root), /9 are new or changed and not scanned yet/);
  const before = read.length;
  await button.click();
  await rest(plugin);
  assert.strictEqual(names(root).length, 12);
  assert.strictEqual(read.length - before, 9);
});

test("Cancel and an instant new scan end with every note, and not stuck", async (t) => {
  const vault = await load(t, VAULT);
  const { plugin } = vault;
  const root = await scan(vault);
  plugin.scan.entries.clear();
  for (let i = 0; i < 5; i++) {
    plugin.scan.start();
    await new Promise((r) => setTimeout(r, i * 3));
    plugin.scan.cancel();
  }
  await plugin.scan.start();
  await rest(plugin);
  assert.strictEqual(names(root).length, 3);
  // With nothing to read, a scan still ends.
  await plugin.scan.start();
  await rest(plugin);
});

test("ignoring a tell drops the saved result, and the row follows", async (t) => {
  const vault = await load(t, VAULT);
  const { app, plugin, read } = vault;
  const root = await scan(vault);
  const file = app.file("work/old/some.md");
  const text = app.files[file.path];
  const { findings } = await plugin.engine.check(text, await plugin.engineSettings());
  read.length = 0;
  plugin.ignore(file, text, findings.filter((f) => f.match === "delve"));
  const tells = () => root.all("tbody tr").find((tr) => tr.textContent.startsWith("some")).all("td")[4].textContent;
  assert.strictEqual(tells(), "1");
  await until(() => tells() === "0", "the row to follow");
  assert.strictEqual(read.length, 1);
  assert.strictEqual(read[0].options.ignored.length, 1);
});

test("an edited note has its row worked out again once it rests", async (t) => {
  const vault = await load(t, VAULT);
  const { app, read } = vault;
  const root = await scan(vault);
  read.length = 0;
  app.files["clean.md"] = SLOP.repeat(4);
  app.times["clean.md"] = 5;
  for (let i = 0; i < 3; i++) app.trigger("modify", app.file("clean.md"));
  assert.match(line(root), /^3 notes/);
  await until(() => read.length === 1 && root.all("tbody tr")[2].textContent.startsWith("some"), "the row to move");
});

test("results follow a renamed folder and go with a deleted note", async (t) => {
  const vault = await load(t, VAULT);
  const { app, read } = vault;
  const root = await scan(vault);
  for (const name of ["work/bad.md", "work/old/some.md"]) {
    app.files[name.replace("work", "job")] = app.files[name];
    delete app.files[name];
  }
  app.trigger("rename", { path: "job" }, "work");
  delete app.files["clean.md"];
  app.trigger("delete", { path: "clean.md" });
  assert.deepStrictEqual(names(root), ["job/bad.md", "job/old/some.md"]);
  read.length = 0;
  await scan(vault);
  assert.strictEqual(read.length, 0);
  assert.deepStrictEqual(Object.keys(JSON.parse(app.stored[STORE]).notes).sort(), ["job/bad.md", "job/old/some.md", "short.md"]);
});

test("Can fix leaves out headings, tells that need the writer, and ignored ones", async (t) => {
  const text = `# A robust plan\n\n${PLAIN}We delve into it, and we utilize it. It's not just a tool, it's a movement.\n`;
  const vault = await load(t, { "a.md": text });
  const root = await scan(vault);
  const { plugin, app } = vault;
  const count = () => root.querySelector("tbody tr").all("td").slice(3, 5).map((td) => Number(td.textContent));
  const { findings } = await plugin.engine.check(text, await plugin.engineSettings());
  const tells = findings.filter((f) => f.weight > 0);
  assert.ok(tells.some((f) => f.heading) && tells.some((f) => f.replacement === undefined));
  assert.deepStrictEqual(count(), [2, tells.length]);
  plugin.ignore(app.file("a.md"), text, findings.filter((f) => f.match === "delve"));
  await until(() => count()[0] === 1, "the count to follow");
});

test("results saved in an older shape are worked out again", async (t) => {
  const first = await load(t, VAULT);
  await scan(first);
  const saved = JSON.parse(first.app.stored[STORE]);
  const next = await load(t, VAULT, { stored: { [STORE]: JSON.stringify({ ...saved, format: saved.format - 1 }) } });
  await scan(next);
  assert.strictEqual(next.read.length, 4);
});

test("a filter and a folder narrow the list", async (t) => {
  const vault = await load(t, VAULT);
  const root = await scan(vault);
  const [filter, folder] = [root.querySelector("input"), root.querySelector("select")];
  assert.deepStrictEqual(folder.all("option").map((o) => o.textContent), ["All folders", "work", "work/old"]);
  folder.value = "work";
  folder.dispatchEvent(new window.Event("change"));
  assert.deepStrictEqual(names(root), ["work/bad.md", "work/old/some.md"]);
  filter.value = "SOME";
  filter.dispatchEvent(new window.Event("input"));
  assert.deepStrictEqual(names(root), ["work/old/some.md"]);
  assert.match(line(root), /^1 of 3 notes\./);
  filter.value = "zzz";
  filter.dispatchEvent(new window.Event("input"));
  assert.match(line(root), /^No note matches\./);
  assert.strictEqual(root.querySelector("table").hidden, true);
});

test("a row opens its note with the panel, and the next row uses the same tab", async (t) => {
  const vault = await load(t, VAULT);
  const { app } = vault;
  const root = await scan(vault);
  const rows = root.all("tbody tr");
  await rows[0].click();
  await until(() => app.revealed.type === "slop-chop-panel", "the panel");
  assert.deepStrictEqual(app.tabs.map((l) => l.state.state.file), ["work/bad.md"]);
  await rows[1].click();
  await until(() => app.tabs[0].state.state.file === "work/old/some.md", "the second note");
  assert.strictEqual(app.tabs.length, 1);
  // A tab that has moved on to another note is not taken over.
  app.tabs[0].state.state.file = "short.md";
  await rows[0].click();
  await until(() => app.tabs.length === 2, "a tab of its own");
  // A note that is open already is shown where it is.
  await rows[0].click();
  await until(() => app.active === app.tabs[1], "the open tab");
  assert.strictEqual(app.tabs.length, 2);
});

test("a note that cannot be read is counted, and three in a row stop the scan", async (t) => {
  const vault = await load(t, VAULT);
  const { app, plugin } = vault;
  const { cachedRead } = app.vault;
  app.vault.cachedRead = async (file) => {
    if (file.path === "clean.md") throw new Error("gone");
    return cachedRead(file);
  };
  const root = await scan(vault);
  assert.match(line(root), /^2 notes\. 1 under 25 words is left out\. 1 could not be checked\.$/);
  plugin.scan.entries.clear();
  app.vault.cachedRead = async () => {
    throw new Error("the disk is gone");
  };
  await scan(vault);
  assert.strictEqual(progress(root), "the disk is gone");
  assert.strictEqual(root.querySelector(".slop-chop-scan-bar button").textContent, "Try again");
});

test("without a worker the scan says why it cannot run, and freezes nothing", async (t) => {
  class Blocked {
    constructor() {
      throw new Error("refused");
    }
  }
  const vault = await load(t, VAULT, { WorkerClass: Blocked });
  const root = await scan(vault);
  assert.match(progress(root), /needs the engine to run in the background/);
  assert.strictEqual(vault.read.length, 0);
});

test("a very long note is left out and said so, and a broken store is an empty one", async (t) => {
  const vault = await load(t, { ...VAULT, "huge.md": "word ".repeat(100001) }, { stored: { [STORE]: "{half a file" } });
  const root = await scan(vault);
  assert.strictEqual(vault.read.length, 4);
  assert.match(line(root), /1 is too long to scan\./);
});

test("a tab the app brings back shows the saved results and scans nothing", async (t) => {
  const first = await load(t, VAULT);
  await scan(first);
  const next = await load(t, VAULT, { stored: first.app.stored });
  const leaf = next.app.workspace.getLeaf("tab");
  await leaf.setViewState({ type: "slop-chop-scan" });
  await until(() => names(leaf.view.contentEl).length === 3, "the saved results");
  assert.strictEqual(next.read.length, 0);
});

test("a long list is drawn in parts as it is scrolled", async (t) => {
  const vault = await load(t, VAULT);
  const root = await scan(vault);
  const { scan: results } = vault.plugin;
  const entry = results.entries.get("clean.md");
  for (let i = 0; i < 450; i++) {
    vault.app.files[`many/${i}.md`] = PLAIN;
    results.entries.set(`many/${i}.md`, entry);
  }
  results.notify();
  assert.strictEqual(names(root).length, 200);
  for (const n of [400, 453, 453]) {
    root.dispatchEvent(new window.Event("scroll"));
    // jsdom measures everything as nothing, so every scroll is near the end.
    assert.strictEqual(names(root).length, n);
  }
});
