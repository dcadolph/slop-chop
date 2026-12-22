/* Tests of whole groups, ignored tells and the score, and the habits behind a score, over real
   CodeMirror editors and the built engine. Run after make obsidian. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { notices, shown } = require("./stubs");
const { undo } = require("@codemirror/commands");
const { LONG, button, key, listed, open, rows, until } = require("./panel");

// HABITS has no tells, and a score made of hedging, rhythm, endings, and commas.
const HABITS = [
  "The plan may change over the winter, leaving the team short of time.",
  "The budget might hold through the spring, giving the group more room.",
  "The staff could move to the new site, keeping the old one open.",
  "The roof may leak in the hard rain, soaking the boxes below it.",
  "The road might close for the week, cutting the town in two.",
  "The shop could open in the fall, holding out for a buyer.",
  "The bus may run on the weekend, stranding the late crowd.",
].join(" ");

const MESSAGE = "No single phrase to fix. This score comes from habits across the note.";
const score = (root) => Number(root.querySelector(".slop-chop-value").textContent);
const title = (root, name) => root.all("h6").find((h) => h.textContent.startsWith(name));

// settled waits until no check is running or planned for a note.
async function settled(plugin, root) {
  await new Promise((r) => setTimeout(r, 400));
  await until(() => !root.querySelector(".is-checking") && plugin.engine.waiting.length === 0, "the checks to end");
}

for (const mode of ["source", "preview"]) {
  test(`Fix all fixes every place of a row in ${mode} mode`, async (t) => {
    const text = `${LONG}We delve. They delve. You delve, and we utilize it.`;
    const { app, cm, root } = await open(t, text, { mode });
    await listed(root, 2);
    await button(root, "delve").click();
    await listed(root, 5);
    assert.ok(button(root, "Ignore all 3") && button(root, "Always keep “delve”"));
    await button(root, "Fix all 3").click();
    await listed(root, 1);
    const now = () => (mode === "source" ? cm.state.doc.toString() : app.files["note.md"]);
    assert.strictEqual(now(), text.replaceAll("delve", "dig"));
    if (mode !== "source") return;
    undo(cm);
    assert.strictEqual(now(), text);
  });
}

test("F on a closed row fixes every place, and on one place inside it only that one", async (t) => {
  const text = `${LONG}We delve. They delve. You delve. All delve.`;
  const { cm, root } = await open(t, text);
  await listed(root, 1);
  await button(root, "delve").click();
  await listed(root, 5);
  root.all(".slop-chop-rows .slop-chop-row")[2].focus();
  await key("f");
  assert.strictEqual(cm.state.doc.toString(), text.replace("They delve", "They dig"));
  await listed(root, 4);
  root.querySelector(".slop-chop-rows .slop-chop-row").focus();
  await key("f");
  assert.strictEqual(cm.state.doc.toString(), text.replaceAll("delve", "dig"));
});

test("F leaves a row of headings alone", async (t) => {
  const text = `# A robust plan\n\n# A robust day\n\n# A robust end\n\n${LONG}`;
  const { cm, root } = await open(t, text);
  await listed(root, 1);
  root.querySelector(".slop-chop-rows .slop-chop-row").focus();
  await key("f");
  assert.strictEqual(cm.state.doc.toString(), text);
  await button(root, "robust").click();
  assert.ok(!button(root, "Fix"));
});

test("I ignores every place of a row, and Undo brings back the list and the score", async (t) => {
  const { plugin, root } = await open(t, `${LONG}We delve. They delve. You delve. We utilize it.`);
  const before = await listed(root, 2);
  await settled(plugin, root);
  const was = score(root);
  root.querySelector(".slop-chop-rows .slop-chop-row").focus();
  await key("i");
  assert.strictEqual(notices.at(-1), "Ignored 3 places.");
  await listed(root, 1);
  assert.match(root.textContent, /1 tell in \d+ words, 3 ignored/);
  await until(() => score(root) < was, "a lower score");
  await shown.at(-1).buttons.find((b) => b.textContent === "Undo").click();
  await until(() => score(root) === was, "the score to return");
  assert.deepStrictEqual(rows(root), before);
  assert.strictEqual(plugin.ignores.count(), 0);
});

test("the Ignored group opens from the header, and only Stop ignoring works there", async (t) => {
  const { plugin, cm, root } = await open(t, `${LONG}We delve. We utilize it.`);
  await listed(root, 2);
  assert.ok(!title(root, "Ignored"));
  root.querySelector(".slop-chop-rows .slop-chop-row").focus();
  await key("i");
  await listed(root, 1);
  assert.strictEqual(cm.dom.all(".slop-chop-mark").length, 1);
  await button(root, "1 ignored").click();
  await listed(root, 2);
  await key("ArrowDown");
  await key("f");
  await key("i");
  assert.ok(cm.state.doc.toString().includes("delve"));
  assert.strictEqual(plugin.ignores.count(), 1);
  await button(root, rows(root)[1]).click();
  const detail = root.querySelector(".slop-chop-detail");
  assert.deepStrictEqual(detail.all("button").map((b) => b.textContent), ["Stop ignoring"]);
  await button(detail, "Stop ignoring").click();
  await until(() => !title(root, "Ignored") && rows(root).length === 2, "the tell to return");
  assert.strictEqual(cm.dom.all(".slop-chop-mark").length, 2);
});

test("ignoring every tell leaves a score made of habits only", async (t) => {
  const text = HABITS.replace("The road", "We delve. We utilize a robust plan. The road");
  const { plugin, root } = await open(t, text);
  await listed(root, 3);
  await settled(plugin, root);
  const was = score(root);
  for (let left = 2; left >= 0; left--) {
    root.querySelector(".slop-chop-rows .slop-chop-row").focus();
    await key("i");
    await listed(root, left);
  }
  await until(() => root.textContent.includes(MESSAGE), "the message");
  await settled(plugin, root);
  const { score: s } = plugin.current.state();
  assert.deepStrictEqual([s.density, s.evidence, s.tells], [0, 0, 0]);
  assert.ok(s.value < was);
  assert.ok(Math.abs(s.value - (s.hedging + s.weighing + s.drumbeat + s.tails + s.clauses + s.cadence)) <= 2);
});

test("ignoring either of two tells that start together never raises the score", async (t) => {
  const { plugin } = await open(t, null);
  const text = `${LONG}Needless to say, it rained.`;
  const settings = { presets: ["cleaver"], dialect: "", voice: {} };
  const { findings, score: was } = await plugin.engine.check(text, settings);
  assert.strictEqual(findings.length, 2);
  assert.strictEqual(findings[0].start, findings[1].start);
  for (const { rule, start, end } of findings) {
    const { score: now } = await plugin.engine.check(text, settings, { ignored: [{ rule, start, end }] });
    assert.strictEqual(now.tells, 1);
    assert.ok(now.value <= was.value, `${rule}: ${was.value} to ${now.value}`);
  }
});

test("a high score with no tells names the habits, here and in the notice and the status bar", async (t) => {
  const { plugin, app, root } = await open(t, HABITS);
  await until(() => root.textContent.includes(MESSAGE), "the message");
  assert.ok(score(root) >= 25);
  const { score: s } = plugin.current.state();
  const habits = root.all(".slop-chop-habit").map((el) => el.textContent);
  assert.ok(habits.length > 0);
  if (s.cadence > Math.max(s.hedging, s.tails, s.clauses)) assert.match(habits[0], /same length/);
  assert.ok(button(root, "Chop note").disabled);
  assert.match(plugin.statusEl.getAttribute("aria-label"), /^(Mixed|Dense with habits)\. No tells, but some habits add to the score\.$/);
  app.revealed = null;
  plugin.chopNote();
  await until(() => notices.length > 0 && !plugin.chopper.running, "the notice");
  assert.strictEqual(notices[0], "Nothing to chop. The score comes from habits across the note.");
  await shown[0].buttons[0].click();
  assert.ok(app.revealed);
});

test("a note with only cleanup left says so and offers to tidy", async (t) => {
  const { root } = await open(t, `${LONG}It is a mat;  it is wet.`);
  await until(() => button(root, "Tidy "), "the button");
  assert.match(root.textContent, /No tells\. (1 small thing|\d+ small things) to tidy\./);
  assert.ok(!/Nothing to chop/.test(root.textContent));
});

test("a chop leaves an ignored tell ignored when it changes the words around it", async (t) => {
  const { plugin, cm, root } = await open(t, `${LONG}We utilize it, then we delve into a robust plan.`);
  await listed(root, 3);
  root.all(".slop-chop-rows .slop-chop-row")[1].focus();
  await key("i");
  await listed(root, 2);
  await settled(plugin, root);
  plugin.chopNote();
  await until(() => notices.length > 0 && !plugin.chopper.running, "the chop");
  assert.match(notices[0], /^Chopped 2 tells\./);
  assert.ok(!/need/.test(notices[0]));
  assert.ok(cm.state.doc.toString().includes("We use it, then we delve into a solid plan."));
  await listed(root, 0);
  await settled(plugin, root);
  assert.match(root.textContent, /0 tells in \d+ words, 1 ignored/);
});
