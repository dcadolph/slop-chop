/* The engine client. It owns the worker, runs one call at a time, and drops work nobody wants
   any more. It holds no Obsidian state, so it runs under plain node in the tests. */
"use strict";

const { decodePayload, startEngine, workerSource } = require("./host");

// LIVE and BACKGROUND are the two priorities. A live call always goes ahead of a waiting
// background one, so a vault scan never holds up the open note.
const LIVE = 0;
const BACKGROUND = 1;

// Engine runs calls against the slop-chop engine, off the main thread where it can.
class Engine {
  // constructor takes the Go glue as a function, the packed engine, and onFallback, which is
  // called once if no worker can start and the engine runs on the main thread instead.
  constructor({ runtime, packed, onFallback }) {
    this.runtime = runtime;
    this.packed = packed;
    this.onFallback = onFallback || (() => {});
    this.mode = "off";
    this.closed = false;
    this.waiting = [];
    this.versions = new Map();
    this.running = false;
    this.booting = null;
    this.runner = null;
    this.noWorker = false;
  }

  // start boots the engine. Callers share one boot, and a boot that failed can be tried again.
  start() {
    if (this.closed) return Promise.reject(new Error("the engine is closed"));
    if (!this.booting) {
      this.booting = this.boot().catch((err) => {
        this.booting = null;
        this.mode = "off";
        throw err;
      });
    }
    return this.booting;
  }

  // boot starts the engine in a worker, or on this thread when a worker cannot start.
  async boot() {
    let runner = null;
    if (!this.noWorker) {
      try {
        runner = await this.bootWorker();
      } catch {
        if (this.closed) throw new Error("the engine is closed");
        this.noWorker = true;
      }
    }
    if (runner) {
      this.mode = "worker";
    } else {
      const call = await startEngine(this.runtime, decodePayload, this.packed);
      runner = { call: async (name, request) => call(name, request), stop() {} };
      this.mode = "main";
    }
    if (this.closed) {
      runner.stop();
      throw new Error("the engine is closed");
    }
    this.runner = runner;
    if (this.mode === "main") this.onFallback();
  }

  // bootWorker starts a worker from inlined source and resolves with its runner once the
  // engine inside it is up. The source is a Blob, so the plugin stays one file.
  async bootWorker() {
    const url = URL.createObjectURL(new Blob([workerSource(this.runtime)], { type: "text/javascript" }));
    let worker;
    let pending = null;
    let dead = null;
    const settle = (err, answer) => {
      const p = pending;
      pending = null;
      if (!p) return;
      if (err) p.reject(err);
      else p.resolve(answer);
    };
    const send = (message) =>
      new Promise((resolve, reject) => {
        if (dead) {
          reject(dead);
          return;
        }
        pending = { resolve, reject };
        worker.postMessage(message);
      });
    const stop = (reason) => {
      dead = dead || new Error(reason || "the engine is closed");
      worker.terminate();
      settle(dead);
    };
    try {
      worker = new Worker(url);
      worker.onmessage = ({ data }) =>
        data.failed === undefined ? settle(null, data.answer) : stop(data.failed);
      worker.onerror = (event) => stop((event && event.message) || "the engine worker failed");
      // close() can arrive while the engine inside the worker is still starting.
      this.stopBoot = stop;
      await send({ packed: this.packed });
    } finally {
      this.stopBoot = null;
      URL.revokeObjectURL(url);
    }
    return { call: (name, request) => send({ name, request }), stop };
  }

  // call runs one engine export and resolves with its answer, or rejects with the engine's own
  // error. With a key, only the newest version of that key matters: the call resolves with null
  // when a newer version was asked for or noted before the answer came.
  call(name, request, { key = null, version = 0, priority = LIVE } = {}) {
    if (this.closed) return Promise.reject(new Error("the engine is closed"));
    if (key !== null) {
      if (this.isStale(key, version)) return Promise.resolve(null);
      this.changed(key, version);
    }
    return new Promise((resolve, reject) => {
      const job = { name, request, key, version, priority, resolve, reject };
      const at = this.waiting.findIndex((other) => other.priority > priority);
      if (at < 0) this.waiting.push(job);
      else this.waiting.splice(at, 0, job);
      this.pump();
    });
  }

  // check reads a note under the given settings. fix asks for the chopped text as well, and range
  // reads one part of the note only. The score leaves out the ignored findings.
  check(text, settings, { fix = false, range = null, ignored = [], ...options } = {}) {
    return this.call("slopCheck", { text, settings, fix, range, ignored }, options);
  }

  // changed notes that a key has moved on to version. Waiting calls for an older version are
  // dropped now, and the answer to one already running is dropped when it lands.
  changed(key, version) {
    if (this.isStale(key, version)) return;
    this.versions.set(key, version);
    this.waiting = this.waiting.filter((job) => {
      if (job.key !== key || job.version >= version) return true;
      job.resolve(null);
      return false;
    });
  }

  // forget drops everything held for a key, for a note that was closed.
  forget(key) {
    this.changed(key, Infinity);
    this.versions.delete(key);
  }

  // isStale reports whether a newer version of the key is known.
  isStale(key, version) {
    return this.versions.has(key) && this.versions.get(key) > version;
  }

  // pump runs waiting calls one at a time. The worker does one thing at a time anyway, and a
  // call that has not been sent can still be dropped or overtaken.
  async pump() {
    if (this.running) return;
    this.running = true;
    while (this.waiting.length > 0) {
      let job = null;
      try {
        await this.start();
        job = this.waiting.shift();
        if (!job) break;
        const answer = await this.run(job);
        if (job.key !== null && this.versions.get(job.key) !== job.version) job.resolve(null);
        else if (answer.error) job.reject(new Error(answer.error));
        else job.resolve(answer);
      } catch (err) {
        job = job || this.waiting.shift();
        if (job) job.reject(err);
      }
    }
    this.running = false;
  }

  // run sends one call to the engine. A call that fails outright means the engine died, so the
  // next call starts a new one.
  async run(job) {
    try {
      return await this.runner.call(job.name, job.request);
    } catch (err) {
      if (this.runner) this.runner.stop();
      this.runner = null;
      this.booting = null;
      this.mode = "off";
      throw err;
    }
  }

  // close stops the worker and refuses every waiting call.
  close() {
    if (this.closed) return;
    this.closed = true;
    const err = new Error("the engine is closed");
    for (const job of this.waiting.splice(0)) job.reject(err);
    if (this.stopBoot) this.stopBoot();
    if (this.runner) this.runner.stop();
    this.runner = null;
    this.mode = "off";
    this.versions.clear();
  }
}

module.exports = { Engine, LIVE, BACKGROUND };
