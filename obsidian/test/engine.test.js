/* Tests for the engine client's queue, on a fake worker whose answers the test releases. */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { Engine, BACKGROUND } = require("../src/engine");

// tick lets every settled promise run its callbacks.
const tick = () => new Promise((r) => setImmediate(r));

// fakeWorker installs a Worker that records each call and answers when told to.
function fakeWorker(t) {
  const made = [];
  globalThis.Worker = class {
    constructor() {
      this.calls = [];
      this.terminated = false;
      made.push(this);
    }
    postMessage(data) {
      if (data.packed) queueMicrotask(() => this.onmessage({ data: {} }));
      else this.calls.push(data.request.text);
    }
    answer(value) {
      this.onmessage({ data: { answer: value } });
    }
    terminate() {
      this.terminated = true;
    }
  };
  t.after(() => delete globalThis.Worker);
  return made;
}

// newEngine returns an engine that never reaches the real payload.
function newEngine(t) {
  const engine = new Engine({ runtime: () => {}, packed: "x" });
  t.after(() => engine.close());
  return engine;
}

test("callers share one boot and calls run one at a time", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const a = engine.check("a", {});
  const b = engine.check("b", {});
  await tick();
  assert.strictEqual(made.length, 1);
  assert.strictEqual(engine.mode, "worker");
  assert.deepStrictEqual(made[0].calls, ["a"]);
  made[0].answer({ n: 1 });
  assert.deepStrictEqual(await a, { n: 1 });
  await tick();
  assert.deepStrictEqual(made[0].calls, ["a", "b"]);
  made[0].answer({ n: 2 });
  assert.deepStrictEqual(await b, { n: 2 });
});

test("a newer version drops the waiting one before it runs", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const other = engine.check("other", {});
  await tick();
  const old = engine.check("v1", {}, { key: "note", version: 1 });
  const fresh = engine.check("v2", {}, { key: "note", version: 2 });
  assert.strictEqual(await old, null);
  made[0].answer({});
  await other;
  await tick();
  assert.deepStrictEqual(made[0].calls, ["other", "v2"]);
  made[0].answer({ n: 2 });
  assert.deepStrictEqual(await fresh, { n: 2 });
});

test("an answer is dropped when the note moved on while it ran", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const running = engine.check("v1", {}, { key: "note", version: 1 });
  await tick();
  engine.changed("note", 2);
  made[0].answer({ n: 1 });
  assert.strictEqual(await running, null);
  assert.strictEqual(await engine.check("v1", {}, { key: "note", version: 1 }), null);
  assert.deepStrictEqual(made[0].calls, ["v1"]);
});

test("a forgotten note drops its work and can be opened again", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const running = engine.check("v5", {}, { key: "note", version: 5 });
  await tick();
  engine.forget("note");
  made[0].answer({});
  assert.strictEqual(await running, null);
  const again = engine.check("v1", {}, { key: "note", version: 1 });
  await tick();
  made[0].answer({ n: 1 });
  assert.deepStrictEqual(await again, { n: 1 });
});

test("live work goes ahead of waiting background work", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const all = [
    engine.check("scan 1", {}, { priority: BACKGROUND }),
    engine.check("scan 2", {}, { priority: BACKGROUND }),
  ];
  await tick();
  all.push(engine.check("live 1", {}), engine.check("live 2", {}));
  for (let i = 0; i < 4; i++) {
    made[0].answer({});
    await tick();
  }
  await Promise.all(all);
  assert.deepStrictEqual(made[0].calls, ["scan 1", "live 1", "live 2", "scan 2"]);
});

test("an engine error rejects that call only", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const bad = engine.check("bad", {});
  const good = engine.check("good", {});
  await tick();
  made[0].answer({ error: "unknown preset" });
  await assert.rejects(bad, /unknown preset/);
  await tick();
  made[0].answer({ n: 1 });
  assert.deepStrictEqual(await good, { n: 1 });
  assert.strictEqual(made.length, 1);
});

test("a worker that dies fails its call and the next call starts another", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const lost = engine.check("lost", {});
  const next = engine.check("next", {});
  await tick();
  made[0].onerror({ message: "out of memory" });
  await assert.rejects(lost, /out of memory/);
  await tick();
  assert.strictEqual(made[0].terminated, true);
  assert.strictEqual(made.length, 2);
  made[1].answer({ n: 1 });
  assert.deepStrictEqual(await next, { n: 1 });
});

test("close stops the worker and refuses running, waiting, and later calls", async (t) => {
  const made = fakeWorker(t);
  const engine = newEngine(t);
  const calls = [engine.check("running", {}), engine.check("waiting", {})];
  const refused = calls.map((c) => assert.rejects(c, /closed/));
  await tick();
  engine.close();
  await Promise.all(refused);
  assert.strictEqual(made[0].terminated, true);
  assert.strictEqual(made.length, 1);
  await assert.rejects(engine.check("later", {}), /closed/);
});

test("close during the boot stops the worker", async (t) => {
  const made = fakeWorker(t);
  globalThis.Worker.prototype.postMessage = () => {};
  const engine = newEngine(t);
  const refused = assert.rejects(engine.start(), /closed/);
  await tick();
  engine.close();
  await refused;
  assert.strictEqual(made[0].terminated, true);
});
